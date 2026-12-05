import { describe, expect, it } from 'vitest';

import type { PathReport } from '../agent-path.js';
import {
  analyzeOutcomes,
  expectedCostUsd,
  fitRouter,
  outcomeRecord,
  outcomeSucceeded,
} from './outcomes.js';
import type { OutcomeRecord } from './outcomes.js';
import type { Strategy, StrategyDecision, TaskProfile } from './types.js';

const PROFILE: TaskProfile = {
  fileCount: 3,
  lines: 100,
  specChars: 100,
  impactSize: 1,
  interfacesTouched: 0,
  hasVisibleTests: true,
  riskFlags: [],
  ambiguity: 0,
};

const decision = (strategy: Strategy): StrategyDecision => ({
  routerVersion: 'router@1',
  strategy,
  insert: { qa: false, planCritique: false, review: strategy === 'reviewed' },
  maxRevisions: 3,
  reasons: [],
});

function record(strategy: Strategy, change: Partial<OutcomeRecord> = {}): OutcomeRecord {
  return {
    routerVersion: 'router@1',
    contextPolicy: 'adaptive',
    profile: PROFILE,
    decision: decision(strategy),
    finalStrategy: strategy,
    escalations: [],
    anomalies: [],
    stopReason: null,
    stagesRun: ['plan', 'code', 'test', 'review'],
    revisionsUsed: 1,
    costUsd: 0.01,
    wallClockMs: 1_000,
    outcome: 'succeeded',
    correct: null,
    failureCause: null,
    qaRan: false,
    qaCaught: 0,
    reviewed: strategy === 'reviewed',
    reviewerBlocks: 0,
    split: 'dev',
    ...change,
  };
}

/** `n` records routed to `strategy`, the first `passing` of them correct. */
function runs(strategy: Strategy, n: number, passing: number, cost = 0.01): OutcomeRecord[] {
  return Array.from({ length: n }, (_, index) =>
    record(strategy, {
      correct: index < passing,
      outcome: index < passing ? 'succeeded' : 'failed',
      costUsd: cost,
    }),
  );
}

const REPORT: PathReport = {
  revisionsUsed: 2,
  planTyped: true,
  resumed: false,
  modelCalls: 5,
  costUsd: 0.05,
  contextPolicy: 'adaptive',
  reviewed: true,
  qaRan: true,
  qaCaught: 1,
  reviewerBlocks: 1,
  orchestration: null,
  trace: [],
};

describe('outcome records', () => {
  it('records an adaptive run from its report, and a fixed one only with a profile from its caller', () => {
    const facts = {
      outcome: 'unresolved' as const,
      correct: true,
      stagesRun: ['plan', 'code'],
      split: 'dev' as const,
      maxRevisions: 3,
    };
    expect(outcomeRecord(REPORT, facts)).toBeNull();

    const fixed = outcomeRecord(REPORT, { ...facts, profile: PROFILE });
    expect(fixed).toMatchObject({
      routerVersion: 'fixed',
      decision: { strategy: 'reviewed', insert: { qa: true, review: true }, maxRevisions: 3 },
      finalStrategy: 'reviewed',
      revisionsUsed: 2,
      costUsd: 0.05,
      qaCaught: 1,
      reviewerBlocks: 1,
      outcome: 'unresolved',
      correct: true,
      wallClockMs: null,
    });

    const routed = outcomeRecord(
      {
        ...REPORT,
        orchestration: {
          routerVersion: 'router@1',
          profile: PROFILE,
          decision: decision('direct'),
          finalStrategy: 'checked',
          escalations: [
            { from: 'direct', to: 'checked', trigger: 'checks-failed', attempt: 1, detail: 'x' },
          ],
          anomalies: [],
          planCritique: null,
          clarification: null,
          stopReason: null,
        },
      },
      facts,
    );
    expect(routed).toMatchObject({
      routerVersion: 'router@1',
      decision: { strategy: 'direct' },
      finalStrategy: 'checked',
    });
    expect(routed?.escalations).toHaveLength(1);
  });

  it('counts success by the independent judge where there is one', () => {
    expect(outcomeSucceeded(record('direct', { outcome: 'unresolved', correct: true }))).toBe(true);
    expect(outcomeSucceeded(record('direct', { outcome: 'succeeded', correct: false }))).toBe(
      false,
    );
    expect(outcomeSucceeded(record('direct', { outcome: 'succeeded', correct: null }))).toBe(true);
  });
});

describe('analyzeOutcomes', () => {
  it('reports success and cost per success by the strategy each task was routed to', () => {
    const analysis = analyzeOutcomes([
      ...runs('direct', 4, 3, 0.01),
      ...runs('reviewed', 2, 2, 0.05),
    ]);

    expect(analysis.n).toBe(6);
    expect(analysis.byStrategy.direct).toMatchObject({ n: 4, succeeded: 3, successRate: 0.75 });
    expect(analysis.byStrategy.direct?.costPerSuccessUsd).toBeCloseTo(0.04 / 3);
    expect(analysis.byStrategy.reviewed?.costPerSuccessUsd).toBeCloseTo(0.05);
    expect(analysis.byStrategy.checked).toBeUndefined();
    expect(analysis.byBucket.map((cell) => [cell.bucket, cell.strategy, cell.n])).toEqual([
      ['small/plain/tested', 'direct', 4],
      ['small/plain/tested', 'reviewed', 2],
    ]);
    expect(analysis.notes[0]).toMatch(/too small to read/);
  });

  it('finds correct work that a reviewer blocked, and what QA caught', () => {
    const analysis = analyzeOutcomes([
      record('reviewed', { outcome: 'unresolved', correct: true, reviewerBlocks: 2 }),
      record('reviewed', { outcome: 'unresolved', correct: false, reviewerBlocks: 1 }),
      record('reviewed', { qaRan: true, qaCaught: 1, correct: true }),
      record('checked', { outcome: 'unresolved', correct: true }),
    ]);

    expect(analysis.specialists).toEqual({
      qaRuns: 1,
      qaCatches: 1,
      reviewedRuns: 3,
      reviewerBlocks: 3,
      correctChangesBlocked: 1,
    });
    expect(analysis.correctButUnaccepted).toBe(2);
    expect(analysis.notes.join(' ')).toMatch(/2 run\(s\) ended without acceptance/);
  });

  it('counts the work spent without progress, and why runs stopped short', () => {
    const analysis = analyzeOutcomes([
      record('checked', {
        anomalies: [{ kind: 'stalled-checks', attempt: 2, detail: 'x' }],
        stopReason: 'no-progress',
      }),
      record('direct', { stopReason: 'budget' }),
      record('direct'),
    ]);

    expect(analysis.duplicatedWork.runsWithAnomaly).toBe(1);
    expect(analysis.duplicatedWork.byKind['stalled-checks']).toBe(1);
    expect(analysis.stops).toEqual({
      budget: 1,
      'no-progress': 1,
      'no-revision': 0,
      'clarification-declined': 0,
      'plan-revision-exhausted': 0,
    });
  });
});

describe('fitRouter', () => {
  it('never fits on anything but the dev split', () => {
    expect(() =>
      fitRouter([...runs('direct', 5, 5), record('direct', { split: 'heldout' })]),
    ).toThrow(/not from the dev split \(heldout\)/);
  });

  it('chooses the cheapest strategy within the tolerance of the best, per bucket', () => {
    const fitted = fitRouter([...runs('direct', 10, 8), ...runs('reviewed', 10, 9)], {
      version: 'router@2-learned',
      minRuns: 5,
      tolerance: 0.15,
    });
    expect(fitted.learned).toEqual({
      version: 'router@2-learned',
      table: { 'small/plain/tested': 'direct' },
    });
    expect(fitted.decisions[0]?.reason).toMatch(
      /within 15\.0 pp of the best, reviewed 90\.0% of 10/,
    );

    const strict = fitRouter([...runs('direct', 10, 8), ...runs('reviewed', 10, 9)], {
      version: 'router@2-learned',
      minRuns: 5,
      tolerance: 0.05,
    });
    expect(strict.learned.table['small/plain/tested']).toBe('reviewed');
  });

  it('leaves a bucket to the rules when no strategy has enough runs there', () => {
    const fitted = fitRouter([...runs('direct', 3, 3), ...runs('reviewed', 4, 4)]);
    expect(fitted.learned.table).toEqual({});
    expect(fitted.decisions).toEqual([
      {
        bucket: 'small/plain/tested',
        strategy: null,
        reason: 'no strategy has 5 runs here; the rules decide',
      },
    ]);
  });
});

describe('expectedCostUsd', () => {
  it('averages the known cost per routed strategy and invents none', () => {
    const expected = expectedCostUsd([
      ...runs('direct', 2, 2, 0.02),
      record('direct', { costUsd: 0.05 }),
      record('checked', { costUsd: null }),
    ]);
    expect(Object.keys(expected)).toEqual(['direct']);
    expect(expected.direct).toBeCloseTo(0.03);
  });
});
