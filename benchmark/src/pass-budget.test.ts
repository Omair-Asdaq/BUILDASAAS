import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { addToPassLedger, assertKnownPassUsage, passPreflight, readPassLedger, recordLivePassRun, writePassLedger } from './pass-budget.js';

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
  it('prints tasks × configs × repeats × routes × cap and allows a pass that fits', () => {
    const decision = passPreflight({
      tasks: 3,
      configs: 3,
      repeats: 1,
      routesPerRun: 1,
      perRouteCapUsd: 0.05,
      ceilingUsd: 0.5,
      spentUsd: 0,
    });

    expect(decision.worstCaseUsd).toBeCloseTo(0.45, 10);
    expect(decision.allowed).toBe(true);
    expect(decision.reason).toBeNull();
    expect(decision.line).toContain(
      '3 task(s) × 3 config(s) × 1 repeat(s) × 1 capped route(s) × $0.050000 cap = $0.450000',
    );
    expect(decision.line).toContain('LIVE_PASS_CAP_USD');
  });

  it('charges the per-route cap once per capped route, so an independent review costs twice', () => {
    // One run of configuration C has a coder route and an independently-capped reviewer route, so its
    // worst case is 2 × the per-route cap; charging it once would understate the pass by up to 2×.
    const oneRoute = passPreflight({
      tasks: 1,
      configs: 1,
      repeats: 1,
      routesPerRun: 1,
      perRouteCapUsd: 0.3,
      ceilingUsd: 0.5,
      spentUsd: 0,
    });
    const twoRoutes = passPreflight({
      tasks: 1,
      configs: 1,
      repeats: 1,
      routesPerRun: 2,
      perRouteCapUsd: 0.3,
      ceilingUsd: 0.5,
      spentUsd: 0,
    });

    expect(oneRoute.worstCaseUsd).toBeCloseTo(0.3, 10);
    expect(oneRoute.allowed).toBe(true);
    // 0.6 crosses the 0.5 ceiling only once both capped routes are charged.
    expect(twoRoutes.worstCaseUsd).toBeCloseTo(0.6, 10);
    expect(twoRoutes.allowed).toBe(false);
    expect(twoRoutes.line).toContain('2 capped route(s)');
  });

  it('refuses a pass whose worst case crosses the ceiling, and names the numbers', () => {
    const decision = passPreflight({
      tasks: 4,
      configs: 3,
      repeats: 3,
      routesPerRun: 1,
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
      routesPerRun: 1,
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
      routesPerRun: 1,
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
      routesPerRun: 1,
      perRouteCapUsd: 0.5,
      ceilingUsd: 0.5,
      spentUsd: 0,
    });
    expect(atCeiling.allowed).toBe(true);

    const over = passPreflight({
      tasks: 2,
      configs: 1,
      repeats: 1,
      routesPerRun: 1,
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

  it('adds a run to the ledger as it stands, so the runs of another invocation are kept', () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    expect(addToPassLedger(path, 0.25, 1)).toEqual({ spentUsd: 0.25, runs: 1, unknownUsage: false });
    // Another invocation records its run in between: it is on the file, so it is not lost.
    writePassLedger(path, { spentUsd: 0.75, runs: 2, unknownUsage: false });
    expect(addToPassLedger(path, 0.5, 1)).toEqual({ spentUsd: 1.25, runs: 3, unknownUsage: false });
    expect(readPassLedger(path)).toEqual({ spentUsd: 1.25, runs: 3, unknownUsage: false });
  });

  it('persists unknown usage so a later invocation cannot treat the subtotal as a complete cost', () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    addToPassLedger(path, 0.1, 1, true);
    expect(readPassLedger(path)).toMatchObject({ spentUsd: 0.1, runs: 1, unknownUsage: true });
    addToPassLedger(path, 0.2, 1);
    expect(readPassLedger(path)).toMatchObject({ runs: 2, unknownUsage: true });
    expect(readPassLedger(path).spentUsd).toBeCloseTo(0.3);
    expect(() => assertKnownPassUsage(readPassLedger(path))).toThrow(/unknown provider usage/);
  });

  it('refuses an invalid uncertainty marker', () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    writeFileSync(path, JSON.stringify({ spentUsd: 0, runs: 1, unknownUsage: 'false' }), 'utf8');
    expect(() => readPassLedger(path)).toThrow(/invalid.*ledger/i);
  });

  it('does not infer complete usage from a nonempty legacy ledger', () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    writePassLedger(path, { spentUsd: 0.1, runs: 1 });
    expect(() => assertKnownPassUsage(readPassLedger(path))).toThrow(/unknown provider usage/);
    expect(addToPassLedger(path, 0.2, 1).unknownUsage).toBe(true);
  });

  it.each([undefined, [{ provider: 'fake' }]])('records incomplete live usage before refusing another run: %s', (unknownUsage) => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    expect(() => recordLivePassRun(path, { costUsd: 0.02, ...(unknownUsage === undefined ? {} : { unknownUsage }) }))
      .toThrow(/unknown provider usage/);
    expect(readPassLedger(path)).toMatchObject({ spentUsd: 0.02, runs: 1, unknownUsage: true });
    expect(() => assertKnownPassUsage(readPassLedger(path))).toThrow(/unknown provider usage/);
  });

  it('records a known-usage live run without blocking the pass', () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    recordLivePassRun(path, { costUsd: 0.02, unknownUsage: [] });
    expect(() => assertKnownPassUsage(readPassLedger(path))).not.toThrow();
  });

  it('refuses a corrupt ledger instead of resetting recorded spend', () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    writeFileSync(path, '{ this is not json', 'utf8');
    expect(() => readPassLedger(path)).toThrow(/invalid.*ledger/i);
    expect(() => addToPassLedger(path, 0.1, 1)).toThrow(/invalid.*ledger/i);
    expect(readFileSync(path, 'utf8')).toBe('{ this is not json');
  });

  it('refuses a nonsense spend rather than counting it', () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    writeFileSync(path, JSON.stringify({ spentUsd: -5, runs: 'many' }), 'utf8');
    expect(() => readPassLedger(path)).toThrow(/invalid.*ledger/i);
  });

  it('refuses an existing unreadable ledger path', () => {
    expect(() => readPassLedger(tempDir('pass-directory-'))).toThrow(/invalid.*ledger/i);
  });
});
