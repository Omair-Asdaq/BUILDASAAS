import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The dev launcher's fail-closed guarantees, checked against the script text and the preflight it reads.
 *
 * The script itself (`scripts/run-dev-restart.ps1`) is PowerShell and is exercised by hand in the
 * evidence (`DEV-52-REMEDIATION-2026-11-27.md`: the full scope runs the preflight and refuses with
 * `fits:false`; the affected scope fits and prints the live command, spending nothing). What a unit
 * test can pin is that the script still *contains* the guards, so a later edit cannot quietly drop one:
 *
 *  - it reads the preflight artifact and refuses when the scope size is not the requested one;
 *  - it refuses when the fit is false for the ledger it will use, before it loads a key;
 *  - it takes the pass cap from the plan rather than a literal, so a cap is never raised here;
 *  - a fresh pass archives the ledger (a copy) and never deletes it.
 */

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const script = readFileSync(join(ROOT, 'scripts', 'run-dev-restart.ps1'), 'utf8');

describe('the dev launcher fails closed', () => {
  it('runs the preflight and checks the scope size against the requested scope', () => {
    expect(script).toContain('restart-preflight.mjs');
    expect(script).toMatch(/\$plan\.scope\.tasks\s+-ne\s+\$expectedTasks/);
    expect(script).toMatch(/\$expectedTasks\s*=\s*if\s*\(\$Scope -eq 'full'\)\s*\{\s*52/);
  });

  it('refuses when the fit is false for the ledger it will use, before any key is loaded', () => {
    // Either the shared ledger fit (no -FreshPass) or the fresh-pass fit (-FreshPass) gates the run.
    expect(script).toMatch(/\$plan\.caps\.fits/);
    expect(script).toMatch(/\$plan\.caps\.freshPassFits/);
    // Every fit check must come before `. live-d-env.ps1`, so a refused scope never reads a key.
    const keyAt = script.indexOf('live-d-env.ps1 *>');
    expect(keyAt).toBeGreaterThan(0);
    for (const marker of ['$plan.caps.fits', '$plan.caps.freshPassFits']) {
      const at = script.indexOf(marker);
      expect(at, marker).toBeGreaterThan(0);
      expect(at, marker).toBeLessThan(keyAt);
    }
  });

  it('takes the pass cap from the plan, not a literal, so it can never raise a recorded cap', () => {
    // The only place LIVE_PASS_CAP_USD is assigned is `[string]$passCap`, and `$passCap` itself is set
    // only from the plan's chosen or fresh-pass cap — never a literal.
    const assignments = [...script.matchAll(/\$env:LIVE_PASS_CAP_USD\s*=\s*(.+)/g)].map((m) => (m[1] ?? '').trim());
    expect(assignments).toHaveLength(1);
    expect(assignments[0]).toContain('$passCap');
    expect(assignments[0]).not.toMatch(/\d/);
    // Every assignment to $passCap is `$null` (the initialiser) or a plan field — never a number.
    const capSources = [...script.matchAll(/\$passCap\s*=\s*(.+)/g)].map((m) => (m[1] ?? '').trim());
    expect(capSources.length).toBeGreaterThanOrEqual(2);
    for (const source of capSources) {
      expect(source, source).toMatch(/\$null|\$plan\.caps\.(chosenPassCapUsd|freshPassCapUsd)/);
      expect(source, source).not.toMatch(/\d/);
    }
  });

  it('a fresh pass archives the ledger as a copy, never deletes it', () => {
    expect(script).toMatch(/\$FreshPass/);
    // The archive is a Copy-Item writing a timestamped sibling (`live-pass-archived-<stamp>.json`).
    expect(script).toMatch(/Copy-Item[^\n]*\$ledgerPath/);
    expect(script).toMatch(/live-pass-archived-\$stamp\.json/);
    // And it never removes the ledger or its parent.
    expect(script).not.toMatch(/Remove-Item[^\n]*live-pass/);
    expect(script).not.toMatch(/Remove-Item[^\n]*\.out/);
  });

  it('archives and resets the ledger only for a live fresh pass, never on a preflight', () => {
    // Both the archive and the zero are inside `if ($Live -and $FreshPass)`; a preflight exits before it.
    const zero = script.indexOf('"spentUsd": 0');
    expect(zero).toBeGreaterThan(0);
    const guard = script.slice(Math.max(0, zero - 900), zero);
    expect(guard).toMatch(/if\s*\(\s*\$Live\s+-and\s+\$FreshPass\s*\)/);
    // And that guard precedes the preflight-only exit.
    const exitAt = script.indexOf('if (-not $Live)');
    expect(exitAt).toBeGreaterThan(zero);
  });

  it('never sets the per-route cap above the recorded 0.115', () => {
    const route = /\$env:LIVE_BUDGET_CAP_USD\s*=\s*'([0-9.]+)'/.exec(script);
    expect(route?.[1]).toBe('0.115');
  });

  it('keeps the recorded 600000 ms provider timeout', () => {
    expect(script).toMatch(/\$env:LIVE_REQUEST_TIMEOUT_MS\s*=\s*'600000'/);
  });

  it('runs one runner for one scope, and points at router@2', () => {
    expect(script).toContain('router-2.json');
    // Exactly one `cli.js run` invocation: a second would be a second writer.
    expect([...script.matchAll(/benchmark\/dist\/cli\.js run /g)]).toHaveLength(1);
  });

  it('is pure ASCII, so Windows PowerShell 5.1 parses it (typographic quotes broke it once)', () => {
    expect(/^[\x00-\x7F]*$/u.test(script)).toBe(true);
  });
});
