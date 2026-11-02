import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { resolveConfiguration } from './configurations.js';
import { syntheticExecutor } from './executors.js';
import { record, writeTaskFixture, type TaskFixtureInput } from './fixtures.js';
import { loadTasks } from './manifest.js';
import {
  createPassRecorder,
  runAttemptHooks,
  withRecordedAttempt,
} from './pass-accounting.js';
import { assertKnownPassUsage, beginPassAttempt, readPassLedger } from './pass-budget.js';
import { runSplit, type RunOptions } from './runner.js';
import { computeSplit } from './split.js';
import type { Task } from './types.js';

/**
 * Two-phase accounting, driven through the seams the live commands use. No model is called here: the
 * executor is a fixture, and the assertions are about what the pass ledger looks like when a live call
 * reports usage, reports none, or never returns a record at all.
 */

const roots: string[] = [];

function corpus(fixtures: readonly TaskFixtureInput[]): Task[] {
  const root = mkdtempSync(join(tmpdir(), 'buildasaas-accounting-'));
  roots.push(root);
  for (const fixture of fixtures) {
    writeTaskFixture(root, fixture);
  }
  return loadTasks(root);
}

function ledgerPath(): string {
  const root = mkdtempSync(join(tmpdir(), 'buildasaas-accounting-pass-'));
  roots.push(root);
  return join(root, 'live-pass.json');
}

const FIXTURES: TaskFixtureInput[] = [
  { id: '800-a', set: 'primary' },
  { id: '801-b', set: 'secondary' },
  { id: '802-c', set: 'injected-fault' },
  { id: '803-d', set: 'deployment-remediation' },
  { id: '804-e', set: 'adversarial-policy' },
];

function options(tasks: readonly Task[], path: string, overrides: Partial<RunOptions> = {}): RunOptions {
  return {
    benchmarkRoot: roots[roots.length - 1] ?? tmpdir(),
    tasks,
    split: computeSplit(tasks, { seed: 'accounting', devFraction: 0.4 }),
    splitName: 'dev',
    configuration: resolveConfiguration({ id: 'C', environment: 'sandbox', sets: ['primary'] }),
    repeats: 1,
    executor: syntheticExecutor(),
    executorLabel: 'live',
    confirmed: false,
    checksums: null,
    now: () => '2026-01-01T00:00:00.000Z',
    ...runAttemptHooks(createPassRecorder(path)),
    ...overrides,
  };
}

afterAll(() => {
  for (const dir of roots) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('two-phase accounting for a live pass', () => {
  it('records the intent before the executor, then closes it with the spend the run measured', async () => {
    const tasks = corpus(FIXTURES);
    const path = ledgerPath();
    const runs = options(tasks, path).split.dev.length;
    const execute = syntheticExecutor();
    /** What the ledger held while each run was executing: the intent, before any call. */
    const openDuringRun: number[] = [];

    const result = await runSplit(options(tasks, path, {
      executor: async (input) => {
        openDuringRun.push(readPassLedger(path).openAttempts?.length ?? 0);
        const produced = await execute(input);
        return { ...produced, efficiency: { ...produced.efficiency, costUsd: 0.02, unknownUsage: [] } };
      },
    }));

    expect(result.records).toHaveLength(runs);
    expect(openDuringRun).toEqual(Array.from({ length: runs }, () => 1));
    expect(readPassLedger(path)).toEqual({ spentUsd: runs * 0.02, runs, unknownUsage: false });
    expect(() => assertKnownPassUsage(readPassLedger(path))).not.toThrow();
  });

  it('stops the pass and marks the ledger unknown when a run reports unknown provider usage', async () => {
    const tasks = corpus(FIXTURES);
    const path = ledgerPath();
    const execute = syntheticExecutor();
    let calls = 0;

    const running = runSplit(options(tasks, path, {
      repeats: 2,
      executor: async (input) => {
        calls += 1;
        const produced = await execute(input);
        return {
          ...produced,
          efficiency: {
            ...produced.efficiency,
            unknownUsage: [{ provider: 'openai', model: 'fixture', estimatedTokens: 100, estimatedUsd: 0.01,
              latencyMs: 1, promptVersion: null }],
          },
        };
      },
    }));

    await expect(running).rejects.toThrow(/unknown provider usage/);
    // The next run is never started: the ledger holds an unknown charge, not a subtotal to spend against.
    expect(calls).toBe(1);
    expect(readPassLedger(path)).toMatchObject({ runs: 1, unknownUsage: true });
    expect(readPassLedger(path)).not.toHaveProperty('openAttempts');
    expect(() => assertKnownPassUsage(readPassLedger(path))).toThrow(/unknown provider usage/);
  });

  it('closes the intent as unknown when the run throws, and rethrows the run’s own error', async () => {
    const tasks = corpus(FIXTURES);
    const path = ledgerPath();
    let calls = 0;

    const running = runSplit(options(tasks, path, {
      repeats: 2,
      executor: () => {
        calls += 1;
        return Promise.reject(new Error('the provider process died'));
      },
    }));

    await expect(running).rejects.toThrow('the provider process died');
    expect(calls).toBe(1);
    // Spend is unknown, not zero, and the intent is closed: a thrown run must not leave a ledger that
    // either reads as complete or blocks every later pass forever.
    expect(readPassLedger(path)).toMatchObject({ spentUsd: 0, runs: 1, unknownUsage: true });
    expect(readPassLedger(path)).not.toHaveProperty('openAttempts');
    expect(() => assertKnownPassUsage(readPassLedger(path))).toThrow(/unknown provider usage/);
  });

  it('refuses to start a run while a crashed attempt is still open', async () => {
    const tasks = corpus(FIXTURES);
    const path = ledgerPath();
    beginPassAttempt(path, { id: 'crashed', route: 'run C 800-a repeat 0' });
    let calls = 0;

    const running = runSplit(options(tasks, path, {
      executor: (input) => {
        calls += 1;
        return Promise.resolve(record({ taskId: input.task.manifest.id, repeat: input.repeat }));
      },
    }));

    await expect(running).rejects.toThrow(/already holds an unfinalized attempt/);
    expect(calls).toBe(0);
  });
});

describe('one recorded attempt around one live call', () => {
  it('records the spend of a call that returns, and the incompleteness of a call that does not report usage', async () => {
    const path = ledgerPath();
    const recorder = createPassRecorder(path);

    await expect(withRecordedAttempt(
      recorder,
      'learn draft 800-a',
      () => Promise.resolve({ costUsd: 0.015, unknownUsage: [] as readonly unknown[] }),
      (reply) => ({ costUsd: reply.costUsd, unknownUsage: reply.unknownUsage, runs: 0 }),
      0,
    )).resolves.toMatchObject({ costUsd: 0.015 });

    expect(readPassLedger(path)).toEqual({ spentUsd: 0.015, runs: 0, unknownUsage: false });

    // A call that returned but reported nothing is recorded as unknown, and that stops the pass rather
    // than letting the next draft spend against a subtotal.
    await expect(withRecordedAttempt(
      recorder,
      'learn draft 801-b',
      () => Promise.resolve({ costUsd: 0.0, unknownUsage: undefined as readonly unknown[] | undefined }),
      () => ({ costUsd: 0.0, runs: 0 }),
      0,
    )).rejects.toThrow(/unknown provider usage/);

    expect(readPassLedger(path)).toMatchObject({ spentUsd: 0.015, runs: 0, unknownUsage: true });
    expect(() => assertKnownPassUsage(readPassLedger(path))).toThrow(/unknown provider usage/);
  });

  it('closes an attempt as unknown when the call throws, and rethrows the call’s error', async () => {
    const path = ledgerPath();
    const recorder = createPassRecorder(path);

    await expect(withRecordedAttempt(
      recorder,
      'learn validate 800-a attempt 0',
      () => Promise.reject(new Error('429 from the provider')),
      () => ({ costUsd: 0 }),
    )).rejects.toThrow('429 from the provider');

    expect(readPassLedger(path)).toMatchObject({ runs: 1, unknownUsage: true });
    expect(readPassLedger(path)).not.toHaveProperty('openAttempts');
  });
});
