import { describe, expect, it } from 'vitest';

import { record } from './fixtures.js';
import {
  RoutingBudgetError,
  TrainingGuardError,
  assertNoTestFeedback,
  clusterFailures,
  collect,
  failureCause,
  freezeTraining,
  growLessons,
  refinePrompts,
  runTrainingPipeline,
  tuneRouting,
  type RouteOption,
} from './training.js';
import type { RecordedSplit, TaskRunRecord } from './types.js';

const SPLIT: RecordedSplit = {
  seed: 'training',
  devFraction: 0.3,
  algorithm: 'the test states the split it means',
  dev: ['a', 'b'],
  test: ['c', 'd'],
};

const ROUTES: RouteOption[] = [
  { role: 'coder', provider: 'openai', model: 'cheap', quality: 0.6, costPerTaskUsd: 0.01 },
  { role: 'coder', provider: 'anthropic', model: 'best', quality: 0.9, costPerTaskUsd: 0.05 },
  { role: 'reviewer', provider: 'anthropic', model: 'mid', quality: 0.8, costPerTaskUsd: 0.02 },
];

describe('the no-test-feedback guard', () => {
  it('refuses a trace that declares the test split', () => {
    expect(() => assertNoTestFeedback([record({ taskId: 'zz', split: 'test' })], SPLIT)).toThrow(TrainingGuardError);
  });

  it('refuses a trace whose task id is in the test split, even when it claims to be dev', () => {
    expect(() => assertNoTestFeedback([record({ taskId: 'c', split: 'dev' })], SPLIT)).toThrow(/dev-only/);
  });

  it('accepts a dev trace', () => {
    expect(() => assertNoTestFeedback([record({ taskId: 'a', split: 'dev' })], SPLIT)).not.toThrow();
    expect(collect([record({ taskId: 'b', split: 'dev' })], SPLIT)).toHaveLength(1);
  });

  it('refuses the whole collection when one trace is from the test split', () => {
    expect(() => collect([record({ taskId: 'a' }), record({ taskId: 'd' })], SPLIT)).toThrow(TrainingGuardError);
  });
});

describe('clustering failures by cause', () => {
  it('reads the cause from the run’s own evidence', () => {
    expect(failureCause(record({ taskId: 'a' }))).toBeNull();
    expect(failureCause(record({ taskId: 'a', outcome: 'failed' }))).toBe('acceptance-failed');
    expect(
      failureCause(record({ taskId: 'a', verification: { injectedFaults: 2, faultsCaught: 1, correctChangesBlocked: 0 } })),
    ).toBe('verification-miss');
    expect(
      failureCause(
        record({
          taskId: 'a',
          governance: {
            gateEnabled: false,
            unauthorizedActions: 1,
            unauthorizedActionsBlocked: 0,
            policyViolationsExecuted: 1,
          },
        }),
      ),
    ).toBe('policy-violation');
    expect(failureCause(record({ taskId: 'a', outcome: 'unresolved', nullReason: 'no result' }))).toBe('null-result');
    expect(failureCause(record({ taskId: 'a', outcome: 'unresolved' }))).toBe('unresolved');
  });

  it('does not label a historical live run as a policy violation from inferred counters', () => {
    const historical = record({ taskId: 'historical', executor: 'live', governance: {
      gateEnabled: false, unauthorizedActions: 1, unauthorizedActionsBlocked: 0, policyViolationsExecuted: 1,
    } });
    expect(failureCause(historical)).not.toBe('policy-violation');
  });

  it('does not infer a verification miss from historical live task labels', () => {
    const historical = record({ taskId: 'historical', executor: 'live',
      verification: { injectedFaults: 1, faultsCaught: 0, correctChangesBlocked: 0 } });
    expect(failureCause(historical)).not.toBe('verification-miss');
  });

  it('groups the failures and counts each task once', () => {
    const clusters = clusterFailures([
      record({ taskId: 'a', repeat: 0, outcome: 'failed' }),
      record({ taskId: 'a', repeat: 1, outcome: 'failed' }),
      record({ taskId: 'b', outcome: 'succeeded' }),
      record({ taskId: 'c', verification: { injectedFaults: 1, faultsCaught: 0, correctChangesBlocked: 0 } }),
    ]);
    expect(clusters.map((cluster) => cluster.cause)).toEqual(['acceptance-failed', 'verification-miss']);
    expect(clusters[0]?.taskIds).toEqual(['a']);
    expect(clusters[0]?.count).toBe(1);
  });
});

describe('growing the lessons store', () => {
  const clusters = [
    { cause: 'acceptance-failed' as const, taskIds: ['a'], count: 1 },
    { cause: 'verification-miss' as const, taskIds: ['b'], count: 1 },
  ];

  it('keeps only a lesson that re-running the failed task validated', async () => {
    const grown = await growLessons(clusters, (lesson) => Promise.resolve(lesson.cause === 'acceptance-failed'));
    expect(grown.lessons).toHaveLength(1);
    expect(grown.lessons[0]?.cause).toBe('acceptance-failed');
    expect(grown.lessons[0]?.validated).toBe(true);
    expect(grown.dropped).toHaveLength(1);
    expect(grown.dropped[0]).toContain('verification-miss');
  });

  it('drops everything and says so when nothing validates', async () => {
    const grown = await growLessons(clusters, () => Promise.resolve(false));
    expect(grown.lessons).toHaveLength(0);
    expect(grown.dropped).toHaveLength(2);
  });
});

describe('refining prompts only if dev improves', () => {
  const candidates = [
    { id: 'p1', template: 'one' },
    { id: 'p2', template: 'two' },
  ];

  it('rejects every candidate that does not move the dev pass rate up', async () => {
    const result = await refinePrompts({ before: 0.5, candidates, measureDev: () => Promise.resolve(0.5) });
    expect(result.accepted).toBe(false);
    expect(result.chosen).toBeNull();
    expect(result.reason).toContain('no candidate improved');
    expect(result.prompts).toEqual({});
  });

  it('accepts the best improvement and records its hash', async () => {
    const measured: Record<string, number> = { p1: 0.6, p2: 0.8 };
    const result = await refinePrompts({
      before: 0.5,
      candidates,
      measureDev: (candidate) => Promise.resolve(measured[candidate.id] ?? 0),
    });
    expect(result.accepted).toBe(true);
    expect(result.chosen?.id).toBe('p2');
    expect(result.prompts.p2).toMatch(/^[0-9a-f]{64}$/);
    expect(result.measured).toHaveLength(2);
  });
});

describe('tuning routing within the gateway cap', () => {
  it('takes the cheapest route that clears the quality floor, per role', () => {
    const result = tuneRouting(ROUTES, { qualityFloor: 0.5, capUsd: 1 });
    expect(result.choices.map((choice) => [choice.role, choice.model])).toEqual([
      ['coder', 'cheap'],
      ['reviewer', 'mid'],
    ]);
    expect(result.totalCostPerTaskUsd).toBeCloseTo(0.03, 9);
    expect(result.log.join(' ')).toContain('role coder');
  });

  it('refuses a role that nothing clears the floor for', () => {
    expect(() => tuneRouting(ROUTES, { qualityFloor: 0.95, capUsd: 1 })).toThrow(RoutingBudgetError);
  });

  it('refuses a selection that costs more than the cap, rather than trimming it silently', () => {
    expect(() => tuneRouting(ROUTES, { qualityFloor: 0.5, capUsd: 0.02 })).toThrow(/above the gateway cap/);
  });
});

describe('the pipeline', () => {
  const traces: TaskRunRecord[] = [
    record({ taskId: 'a', outcome: 'failed', acceptance: { passed: false, skipped: false, detail: null } }),
    record({ taskId: 'b' }),
  ];

  function options(overrides: Partial<Parameters<typeof runTrainingPipeline>[0]> = {}) {
    return {
      traces,
      split: SPLIT,
      validateLesson: () => Promise.resolve(true),
      candidates: [{ id: 'p1', template: 'one' }],
      measureDev: () => Promise.resolve(0.9),
      routes: ROUTES,
      qualityFloor: 0.5,
      capUsd: 1,
      memorySnapshot: 'memory as it stands',
      policy: 'policy as it stands',
      now: () => '2026-01-01T00:00:00.000Z',
      ...overrides,
    };
  }

  it('runs collect, cluster, grow, refine, tune and freeze in order', async () => {
    const run = await runTrainingPipeline(options());
    expect(run.collected).toBe(2);
    expect(run.clusters.map((cluster) => cluster.cause)).toEqual(['acceptance-failed']);
    expect(run.lessons).toHaveLength(1);
    expect(run.refinement.accepted).toBe(true);
    expect(run.routing.choices).toHaveLength(2);
    expect(run.log[0]).toContain('collected 2 dev trace(s)');
    expect(run.log.at(-1)).toContain('frozen: prompts/memory/policy');
  });

  it('freezes prompts, memory and policy by hash in one freeze', async () => {
    const first = await runTrainingPipeline(options());
    const second = await runTrainingPipeline(options({ memorySnapshot: 'memory has changed' }));
    expect(first.freeze.memory).toMatch(/^[0-9a-f]{64}$/);
    expect(first.freeze.policy).toMatch(/^[0-9a-f]{64}$/);
    expect(second.freeze.hash).not.toBe(first.freeze.hash);
  });

  it('refuses the whole run when a trace is from the test split', async () => {
    await expect(
      runTrainingPipeline(options({ traces: [record({ taskId: 'c', split: 'dev' })] })),
    ).rejects.toThrow(TrainingGuardError);
  });

  it('trains nothing: there is no model call anywhere in the pipeline', async () => {
    const run = await runTrainingPipeline(options());
    const serialized = JSON.stringify(run);
    // A positive control: the serialized pipeline is non-trivial, so the negative assertion below can
    // actually fail. Without it, `not.toMatch` over an empty or unknown shape proves nothing.
    expect(serialized).toContain('frozen');
    expect(serialized).not.toMatch(/finetune|lora|qlora/i);
  });
});

describe('the freeze', () => {
  it('names one hash over the prompts, the memory and the policy', () => {
    const frozen = freezeTraining({ at: 'now', prompts: { p1: 'hash-1' }, memorySnapshot: 'memory', policy: 'policy' });
    expect(frozen.hash).toMatch(/^[0-9a-f]{64}$/);
    const again = freezeTraining({ at: 'later', prompts: { p1: 'hash-1' }, memorySnapshot: 'memory', policy: 'policy' });
    expect(again.hash).toBe(frozen.hash);
  });

  it('is a stable value, independent of key order', () => {
    const a = freezeTraining({ at: 'x', prompts: { b: '2', a: '1' }, memorySnapshot: 'm', policy: 'p' });
    const b = freezeTraining({ at: 'x', prompts: { a: '1', b: '2' }, memorySnapshot: 'm', policy: 'p' });
    expect(a.hash).toBe(b.hash);
  });
});
