import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { passPreflight, readPassLedger, writePassLedger } from './pass-budget.js';

const dirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('the pass preflight', () => {
  it('prints tasks × configs × repeats × cap and allows a pass that fits', () => {
    const decision = passPreflight({
      tasks: 3,
      configs: 3,
      repeats: 1,
      perRouteCapUsd: 0.05,
      ceilingUsd: 0.5,
      spentUsd: 0,
    });

    expect(decision.worstCaseUsd).toBeCloseTo(0.45, 10);
    expect(decision.allowed).toBe(true);
    expect(decision.reason).toBeNull();
    expect(decision.line).toContain('3 task(s) × 3 config(s) × 1 repeat(s) × $0.050000 cap = $0.450000');
    expect(decision.line).toContain('LIVE_PASS_CAP_USD');
  });

  it('refuses a pass whose worst case crosses the ceiling, and names the numbers', () => {
    const decision = passPreflight({
      tasks: 4,
      configs: 3,
      repeats: 3,
      perRouteCapUsd: 0.25,
      ceilingUsd: 0.5,
      spentUsd: 0,
    });

    expect(decision.allowed).toBe(false);
    expect(decision.reason ?? '').toContain('9.000000');
    expect(decision.reason ?? '').toContain('0.500000');
  });

  it('counts what the pass already spent, so several invocations share one ceiling', () => {
    const first = passPreflight({
      tasks: 3,
      configs: 1,
      repeats: 1,
      perRouteCapUsd: 0.15,
      ceilingUsd: 0.5,
      spentUsd: 0,
    });
    expect(first.allowed).toBe(true);

    // The same pass, after two recorded runs are on the ledger: 0.39 + 0.15 crosses 0.5.
    const third = passPreflight({
      tasks: 3,
      configs: 1,
      repeats: 1,
      perRouteCapUsd: 0.15,
      ceilingUsd: 0.5,
      spentUsd: 0.39,
    });
    expect(third.allowed).toBe(false);
  });

  it('is refused exactly at the boundary crossing, and allowed at the ceiling itself', () => {
    const atCeiling = passPreflight({
      tasks: 1,
      configs: 1,
      repeats: 1,
      perRouteCapUsd: 0.5,
      ceilingUsd: 0.5,
      spentUsd: 0,
    });
    expect(atCeiling.allowed).toBe(true);

    const over = passPreflight({
      tasks: 2,
      configs: 1,
      repeats: 1,
      perRouteCapUsd: 0.5,
      ceilingUsd: 0.5,
      spentUsd: 0,
    });
    expect(over.allowed).toBe(false);
  });
});

describe('the pass ledger', () => {
  it('reads an absent ledger as an empty pass', () => {
    expect(readPassLedger(join(tempDir('pass-'), 'live-pass.json'))).toEqual({ spentUsd: 0, runs: 0 });
  });

  it('round-trips a recorded pass', () => {
    const path = join(tempDir('pass-'), 'nested', 'live-pass.json');
    writePassLedger(path, { spentUsd: 0.1234, runs: 4 });
    expect(readPassLedger(path)).toEqual({ spentUsd: 0.1234, runs: 4 });
  });

  it('reads a corrupt ledger as an empty pass rather than trusting it', () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    writeFileSync(path, '{ this is not json', 'utf8');
    expect(readPassLedger(path)).toEqual({ spentUsd: 0, runs: 0 });
  });

  it('refuses a nonsense spend rather than counting it', () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    writeFileSync(path, JSON.stringify({ spentUsd: -5, runs: 'many' }), 'utf8');
    expect(readPassLedger(path)).toEqual({ spentUsd: 0, runs: 0 });
  });
});
