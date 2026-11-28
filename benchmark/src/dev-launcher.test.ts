import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The dev launcher's fail-closed guarantees, checked against the script text and the preflight it reads.
 *
 * The script itself (`scripts/run-dev-restart.ps1`) is PowerShell and is exercised by hand in the
 * evidence (`DEV-52-INTEGRITY-CONTINUATION-2026-11-27.md`: the full scope refuses on the real ledger and
 * points at batches; a `-Scope sets` batch and the affected scope pass the gate and spend nothing). What
 * a unit test can pin is that the script still *contains* the guards, so a later edit cannot quietly drop
 * one:
 *
 *  - it reads the preflight artifact and refuses when the scope size is not the requested one;
 *  - it refuses when the fit is false for the **real** pass ledger, before it loads a key;
 *  - it takes the pass cap from the plan rather than a literal, so a cap is never raised here;
 *  - it never resets, archives or zeroes the pass ledger — the `-FreshPass` reset is gone and must not
 *    come back.
 */

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const script = readFileSync(join(ROOT, 'scripts', 'run-dev-restart.ps1'), 'utf8');
/**
 * The script with its comments removed. The header documents that `-FreshPass` was removed, so the
 * "never resets" checks must look at the operative code, not the prose explaining the removal.
 */
const code = script
  .replace(/<#[\s\S]*?#>/g, ' ')
  .replace(/(?<![\w"'`])#[^\n]*/g, ' ');

describe('the dev launcher fails closed', () => {
  it('runs the preflight and checks the scope size against the requested scope', () => {
    expect(script).toContain('restart-preflight.mjs');
    expect(script).toMatch(/\$plan\.scope\.tasks\s+-ne\s+\$expectedTasks/);
    expect(script).toMatch(/\$expectedTasks\s*=\s*if\s*\(\$Scope -eq 'full'\)\s*\{\s*52/);
  });

  it('refuses when the fit is false for the real ledger it will use, before any key is loaded', () => {
    // Only one fit reading exists now: the real ledger. There is no fresh-pass alternative to fall back on.
    expect(script).toMatch(/\$plan\.caps\.fits/);
    expect(script).toMatch(/\$plan\.caps\.chosenPassCapUsd/);
    // The fit check must come before `. live-d-env.ps1`, so a refused scope never reads a key.
    const keyAt = script.indexOf('live-d-env.ps1 *>');
    expect(keyAt).toBeGreaterThan(0);
    const fitAt = script.indexOf('$plan.caps.fits');
    expect(fitAt).toBeGreaterThan(0);
    expect(fitAt).toBeLessThan(keyAt);
  });

  it('takes the pass cap from the plan, not a literal, so it can never raise a recorded cap', () => {
    const assignments = [...script.matchAll(/\$env:LIVE_PASS_CAP_USD\s*=\s*(.+)/g)].map((m) => (m[1] ?? '').trim());
    expect(assignments).toHaveLength(1);
    expect(assignments[0]).toContain('$passCap');
    expect(assignments[0]).not.toMatch(/\d/);
    // Every assignment to $passCap is the plan's chosen cap — never a literal, never a fresh-pass value.
    const capSources = [...script.matchAll(/\$passCap\s*=\s*(.+)/g)].map((m) => (m[1] ?? '').trim());
    expect(capSources.length).toBeGreaterThanOrEqual(1);
    for (const source of capSources) {
      expect(source, source).toMatch(/\$plan\.caps\.chosenPassCapUsd/);
      expect(source, source).not.toMatch(/\d/);
    }
  });

  it('never resets, archives or zeroes the pass ledger', () => {
    // The operative reset (`-FreshPass` + `Copy-Item` + `{ "spentUsd": 0 }`) must be entirely gone from
    // the code. The header comment may describe its removal; the executable script may not contain it.
    expect(code).not.toMatch(/\$FreshPass/);
    expect(code).not.toMatch(/-FreshPass/);
    expect(code).not.toMatch(/live-pass-archived/);
    expect(code).not.toMatch(/"spentUsd":\s*0/);
    expect(code).not.toMatch(/Copy-Item[^\n]*live-pass/);
    expect(code).not.toMatch(/Set-Content[^\n]*live-pass/);
    expect(code).not.toMatch(/Remove-Item[^\n]*live-pass/);
    // It reads the ledger's identity only (Get-FileHash over $ledgerPath never writes).
    expect(code).toMatch(/Get-FileHash[^\n]*\$ledgerPath/);
    expect(code).toMatch(/\$ledgerPath\s*=\s*[^\n]*live-pass/);
  });

  it('never overwrites an existing preflight artifact, so a dry run cannot clobber recorded evidence', () => {
    expect(script).toMatch(/Test-Path -LiteralPath \$preflightOut/);
    expect(script).toMatch(/refusing to overwrite the existing preflight/);
  });

  it('supports a sequential, per-set batch scope for a scope that does not fit one invocation', () => {
    expect(script).toMatch(/ValidateSet\('affected', 'full', 'sets'\)/);
    expect(script).toMatch(/\$env:RESTART_SETS\s*=/);
    expect(script).toContain('-Scope sets');
  });

  it('defaults the per-route cap to the recorded 0.115 and takes an explicit owner override', () => {
    expect(script).toMatch(/\[double\]\$RouteCap\s*=\s*0\.115/u);
    expect(script).toMatch(/\$env:LIVE_BUDGET_CAP_USD\s*=\s*\[string\]\$RouteCap/u);
    // The preflight must cost the same cap the run uses.
    expect(script).toMatch(/\$env:RESTART_ROUTE_CAP_USD\s*=\s*\[string\]\$RouteCap/u);
    expect(script).toMatch(/\[ValidateRange\(0\.000001, 1000\)\]/u);
  });

  it('keeps the recorded 600000 ms provider timeout', () => {
    expect(script).toMatch(/\$env:LIVE_REQUEST_TIMEOUT_MS\s*=\s*'600000'/);
  });

  it('keeps the 800000 token budget and a 24576 default completion ceiling', () => {
    expect(script).toMatch(/\$env:LIVE_BUDGET_TOKENS\s*=\s*'800000'/u);
    expect(script).toMatch(/\[int\]\$MaxTokens\s*=\s*24576/u);
    expect(script).toMatch(/\$env:LIVE_AGENT_MAX_TOKENS\s*=\s*\[string\]\$MaxTokens/u);
  });

  it('supports a task-scoped re-run with its own completion ceiling', () => {
    expect(script).toMatch(/\[string\]\$Tasks\s*=\s*''/u);
    expect(script).toMatch(/\$env:RESTART_TASKS\s*=/u);
    expect(script).toMatch(/\$env:RESTART_MAX_TOKENS\s*=\s*\[string\]\$MaxTokens/u);
    expect(script).toMatch(/@taskArg/u);
    expect(script).toMatch(/--tasks/u);
    expect(script).toMatch(/tasks=\$taskLabel/u);
  });

  it('runs one runner for one scope, and points at router@2', () => {
    expect(script).toContain('router-2.json');
    expect([...script.matchAll(/benchmark\/dist\/cli\.js run /g)]).toHaveLength(1);
  });

  it('is pure ASCII, so Windows PowerShell 5.1 parses it (typographic quotes broke it once)', () => {
    expect(/^[\x00-\x7F]*$/u.test(script)).toBe(true);
  });
});

describe('the dev launcher allows one runner at a time', () => {
  it('takes one atomic repository lock before it spawns any child', () => {
    // The lock is a file created with CreateNew, so two launchers cannot both create it.
    expect(script).toMatch(/\$lockPath\s*=\s*[^\n]*dev-restart\.lock/);
    expect(script).toMatch(/New-Object System\.IO\.FileStream\([^\n]*\[System\.IO\.FileMode\]::CreateNew/);
    expect(script).toMatch(/\[System\.IO\.FileShare\]::None/);
    // DeleteOnClose makes the close itself remove the file: no close-then-delete window.
    expect(script).toMatch(/\[System\.IO\.FileOptions\]::DeleteOnClose/);
    // It must be acquired before the preflight (the first child) and before any key is loaded.
    const lockAt = script.indexOf('New-Object System.IO.FileStream');
    expect(lockAt).toBeGreaterThan(0);
    expect(lockAt).toBeLessThan(script.indexOf('benchmark/semester/restart-preflight.mjs'));
    expect(lockAt).toBeLessThan(script.indexOf('live-d-env.ps1 *>'));
  });

  it('releases the lock on normal completion and on error, and never touches another process', () => {
    expect(script).toMatch(/finally\s*\{[\s\S]*\$lockStream\.Dispose\(\)/);
    // The close is the release (DeleteOnClose). A separate delete could remove a lock a new launcher
    // acquired in the interval, so there must not be one.
    expect(script).not.toMatch(/Remove-Item -LiteralPath \$lockPath/);
    // It only disposes a lock it acquired, so a launcher that was refused cannot release the owner's.
    expect(script).toMatch(/if \(\$null -ne \$lockStream\)[\s\S]*\$lockStream\.Dispose\(\)/);
    expect(code).not.toMatch(/Stop-Process|taskkill|Get-Process[^\n]*Stop-Process/iu);
  });

  it('documents hard termination and a leftover file as a manual recovery', () => {
    expect(script).toMatch(/hard-killed/u);
    expect(script).toMatch(/leftover (file|lock)/u);
    expect(script).toMatch(/remove \$lockPath/u);
    expect(script).toMatch(/live-pass\.json/u);
  });

  it('uses the dependency-complete Python image and records the chosen reasoning effort', () => {
    expect(script).toMatch(/LIVE_PYTHON_ACCEPTANCE_IMAGE = 'buildasaas-semester-python:3\.12'/u);
    // The coder runs at the provider default unless the owner passes an explicit effort.
    expect(script).toMatch(/\[ValidateSet\('', 'low', 'medium', 'high'\)\]/u);
    expect(script).toMatch(/\[string\]\$ReasoningEffort = ''/u);
    expect(script).toMatch(/\$env:MODEL_REASONING_EFFORT = \$ReasoningEffort/u);
    // The run's START line must name the image and the effort, so the record says what actually ran.
    expect(script).toMatch(/reasoning_effort=\$reasoningLabel/u);
    expect(script).toMatch(/python_image=\$env:LIVE_PYTHON_ACCEPTANCE_IMAGE/u);
  });
});
