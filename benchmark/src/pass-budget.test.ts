import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  PASS_LOCK_STALE_MS,
  addToPassLedger,
  assertKnownPassUsage,
  beginPassAttempt,
  finalizePassAttempt,
  passLockPath,
  passPreflight,
  readPassLedger,
  recordLivePassRun,
  withPassLedgerLock,
  writePassLedger,
} from './pass-budget.js';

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

/**
 * The module as it is on disk, so a child process exercises the same code this process does — a crash
 * simulated by "do not call the second function" would not be the same evidence.
 */
const MODULE_URL = new URL('./pass-budget.ts', import.meta.url).href;

/** A separate Node process running `body` against the real module. */
function spawnChild(body: string, args: readonly string[]): Promise<{ code: number | null; stderr: string }> {
  const dir = tempDir('pass-child-');
  const script = join(dir, 'child.mjs');
  writeFileSync(
    script,
    `import { addToPassLedger, beginPassAttempt } from ${JSON.stringify(MODULE_URL)};\n${body}\n`,
    'utf8',
  );
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, stderr }));
  });
}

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

describe('two-phase attempts', () => {
  it('records an intent before the call, and refuses a preflight until it is finalized', () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    expect(() => assertKnownPassUsage(readPassLedger(path))).not.toThrow();

    const attempt = beginPassAttempt(path, { id: 'attempt-1', at: '2026-11-01T00:00:00.000Z', route: 'run C 001-a repeat 0' });

    // On disk, not only in memory: this is what a crash has to leave behind.
    expect(readPassLedger(path)).toEqual({
      spentUsd: 0,
      runs: 0,
      openAttempts: [{ id: 'attempt-1', route: 'run C 001-a repeat 0', startedAt: '2026-11-01T00:00:00.000Z' }],
    });
    expect(attempt.id).toBe('attempt-1');
    expect(() => assertKnownPassUsage(readPassLedger(path))).toThrow(/no recorded outcome.*run C 001-a repeat 0/);
  });

  it('closes an intent with the spend it measured, and the pass is allowed again', () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    const attempt = beginPassAttempt(path, { id: 'attempt-1', route: 'run C 001-a repeat 0' });

    const after = finalizePassAttempt(path, attempt.id, { costUsd: 0.02, unknownUsage: [] });

    expect(after).toEqual({ spentUsd: 0.02, runs: 1, unknownUsage: false });
    expect(readPassLedger(path)).not.toHaveProperty('openAttempts');
    expect(() => assertKnownPassUsage(readPassLedger(path))).not.toThrow();
  });

  it('closes an intent whose usage was missing as unknown, and stops the pass', () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    const attempt = beginPassAttempt(path, { id: 'attempt-1', route: 'run C 001-a repeat 0' });

    const after = finalizePassAttempt(path, attempt.id, { costUsd: 0.05 });

    expect(after).toMatchObject({ spentUsd: 0.05, runs: 1, unknownUsage: true });
    expect(() => assertKnownPassUsage(readPassLedger(path))).toThrow(/unknown provider usage/);
  });

  it('counts an attempt that is not a run as none, so a draft does not inflate the run count', () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    const attempt = beginPassAttempt(path, { id: 'attempt-1', route: 'learn draft 001-a' });
    const after = finalizePassAttempt(path, attempt.id, { costUsd: 0.001, unknownUsage: [], runs: 0 });
    expect(after).toEqual({ spentUsd: 0.001, runs: 0, unknownUsage: false });
  });

  it('refuses a second intent while one is open, and keeps the first', () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    beginPassAttempt(path, { id: 'attempt-1', route: 'run C 001-a repeat 0' });

    expect(() => beginPassAttempt(path, { id: 'attempt-2', route: 'run C 001-b repeat 0' }))
      .toThrow(/already holds an unfinalized attempt.*attempt-1/);
    expect(readPassLedger(path).openAttempts?.map((attempt) => attempt.id)).toEqual(['attempt-1']);
  });

  it('refuses to finalize an id it does not hold, and leaves the ledger unchanged', () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    beginPassAttempt(path, { id: 'attempt-1', route: 'run C 001-a repeat 0' });
    const before = readFileSync(path, 'utf8');

    expect(() => finalizePassAttempt(path, 'attempt-2', { costUsd: 0.02, unknownUsage: [] }))
      .toThrow(/holds no unfinalized attempt 'attempt-2'/);
    expect(readFileSync(path, 'utf8')).toBe(before);
  });

  it('an attempt whose process died between the intent and the outcome is left on the ledger and refuses', async () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    // A real second process: it records the intent and exits without ever closing it.
    const child = await spawnChild(
      "beginPassAttempt(process.argv[2], { route: 'run C 999-crash repeat 0', id: 'crashed-attempt' });",
      [path],
    );
    expect(child.code).toBe(0);

    const ledger = readPassLedger(path);
    expect(ledger.spentUsd).toBe(0);
    expect(ledger.openAttempts).toHaveLength(1);
    expect(() => assertKnownPassUsage(ledger)).toThrow(/1 live attempt\(s\) with no recorded outcome/);
    expect(() => beginPassAttempt(path, { route: 'run C 001-a repeat 0' }))
      .toThrow(/already holds an unfinalized attempt/);
  });

  it('refuses a nonsense spend instead of writing it, and keeps the previous content', () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    writePassLedger(path, { spentUsd: 0.4, runs: 3, unknownUsage: false });
    const before = readFileSync(path, 'utf8');

    expect(() => addToPassLedger(path, Number.NaN, 1)).toThrow(/finite, non-negative USD amount/);
    expect(() => addToPassLedger(path, 0.1, 1.5)).toThrow(/whole number of runs/);
    expect(readFileSync(path, 'utf8')).toBe(before);

    const attempt = beginPassAttempt(path, { id: 'attempt-1', route: 'run C 001-a repeat 0' });
    const withIntent = readFileSync(path, 'utf8');
    expect(() => finalizePassAttempt(path, attempt.id, { costUsd: -1, unknownUsage: [] }))
      .toThrow(/finite, non-negative USD amount/);
    expect(readFileSync(path, 'utf8')).toBe(withIntent);
    // The intent is still open, so the pass still refuses: a failed write never looks like a closed one.
    expect(() => assertKnownPassUsage(readPassLedger(path))).toThrow(/no recorded outcome/);
  });

  it('writes through a temp file, so no half-written ledger and no temp file is left behind', () => {
    const dir = tempDir('pass-');
    const path = join(dir, 'live-pass.json');
    writePassLedger(path, { spentUsd: 0.1, runs: 1, unknownUsage: false });
    expect(readdirSync(dir)).toEqual(['live-pass.json']);
    expect(readPassLedger(path)).toEqual({ spentUsd: 0.1, runs: 1, unknownUsage: false });
  });
});

describe('serialized updates', () => {
  it('waits for a lock another writer holds, then refuses rather than writing over it', () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    writePassLedger(path, { spentUsd: 0.5, runs: 2, unknownUsage: false });
    writeFileSync(passLockPath(path), '', 'utf8');

    let ran = false;
    expect(() => withPassLedgerLock(path, () => { ran = true; }, { waitMs: 25 }))
      .toThrow(/locked by another writer/);
    expect(ran).toBe(false);
    expect(readPassLedger(path)).toMatchObject({ spentUsd: 0.5, runs: 2 });
  });

  it('breaks a lock a crashed writer left behind instead of refusing forever', () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    writeFileSync(passLockPath(path), '', 'utf8');
    const abandoned = new Date(Date.now() - PASS_LOCK_STALE_MS - 60_000);
    utimesSync(passLockPath(path), abandoned, abandoned);

    expect(addToPassLedger(path, 0.25, 1)).toEqual({ spentUsd: 0.25, runs: 1, unknownUsage: false });
    expect(existsSync(passLockPath(path))).toBe(false);
  });

  it('two processes updating one ledger keep every update', async () => {
    const path = join(tempDir('pass-'), 'live-pass.json');
    const rounds = 4;
    const children = 3;
    const body = 'const path = process.argv[2]; const rounds = Number(process.argv[3]);\n' +
      'for (let i = 0; i < rounds; i += 1) { addToPassLedger(path, 0.01, 1); }';
    const results = await Promise.all(
      Array.from({ length: children }, () => spawnChild(body, [path, String(rounds)])),
    );
    for (const result of results) {
      expect(result.code, result.stderr).toBe(0);
    }

    // 12 serialized read-modify-write updates. Any lost update shows up here as a smaller total: the
    // assertion is that the arithmetic is exact, not that the file merely parses.
    const ledger = readPassLedger(path);
    expect(ledger.runs).toBe(children * rounds);
    expect(ledger.spentUsd).toBeCloseTo(children * rounds * 0.01, 10);
    expect(ledger).not.toHaveProperty('openAttempts');
    expect(existsSync(passLockPath(path))).toBe(false);
  });
});
