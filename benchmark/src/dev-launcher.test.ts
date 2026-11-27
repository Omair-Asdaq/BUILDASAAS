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
 *  - it refuses when `caps.fits` is false, before it loads a key;
 *  - it takes the pass cap from the plan rather than a literal, so a cap is never raised here.
 */

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const script = readFileSync(join(ROOT, 'scripts', 'run-dev-restart.ps1'), 'utf8');

describe('the dev launcher fails closed', () => {
  it('runs the preflight and checks the scope size against the requested scope', () => {
    expect(script).toContain('restart-preflight.mjs');
    expect(script).toMatch(/\$plan\.scope\.tasks\s+-ne\s+\$expectedTasks/);
    expect(script).toMatch(/\$expectedTasks\s*=\s*if\s*\(\$Scope -eq 'full'\)\s*\{\s*52/);
  });

  it('refuses when the recorded caps do not cover the scope, before any key is loaded', () => {
    expect(script).toMatch(/\$plan\.caps\.fits/);
    // The fit check must come before `. live-d-env.ps1`, so a refused scope never even reads a key.
    const fitAt = script.indexOf('$plan.caps.fits');
    const keyAt = script.indexOf('live-d-env.ps1 *>');
    expect(fitAt).toBeGreaterThan(0);
    expect(keyAt).toBeGreaterThan(0);
    expect(fitAt).toBeLessThan(keyAt);
  });

  it('takes the pass cap from the plan, not a literal, so it can never raise a recorded cap', () => {
    // The only place LIVE_PASS_CAP_USD is assigned must read the plan's chosen cap.
    const assignments = [...script.matchAll(/\$env:LIVE_PASS_CAP_USD\s*=\s*(.+)/g)].map((m) => (m[1] ?? '').trim());
    expect(assignments).toHaveLength(1);
    expect(assignments[0]).toContain('$plan.caps.chosenPassCapUsd');
    expect(assignments[0]).not.toMatch(/\d/);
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
