import { parseLearnedTable } from '@buildasaas/runtime';
import type { OutcomeRecord, Strategy } from '@buildasaas/runtime';
import { describe, expect, it } from 'vitest';

import { record } from './fixtures.js';
import { fitFromRecords, outcomesOf, renderFit, renderOutcomes } from './outcomes.js';
import { TrainingGuardError } from './training.js';
import type { RecordedSplit, TaskRunRecord } from './types.js';

const SPLIT: RecordedSplit = {
  seed: 'fixture-seed',
  devFraction: 0.5,
  algorithm: 'fixture',
  dev: ['d1', 'd2', 'd3', 'd4', 'd5', 'd6'],
  test: ['t1'],
};

function outcome(strategy: Strategy, correct: boolean | null, change: Partial<OutcomeRecord> = {}): OutcomeRecord {
  return {
    routerVersion: 'router@1',
    contextPolicy: 'adaptive',
    profile: {
      fileCount: 3,
      lines: 100,
      specChars: 100,
      impactSize: 1,
      interfacesTouched: 0,
      hasVisibleTests: true,
      riskFlags: [],
      ambiguity: 0,
    },
    decision: {
      routerVersion: 'router@1',
      strategy,
      insert: { qa: false, planCritique: false, review: strategy === 'reviewed' },
      maxRevisions: 2,
      reasons: [],
    },
    finalStrategy: strategy,
    escalations: [],
    anomalies: [],
    stopReason: null,
    stagesRun: ['plan', 'code', 'test'],
    revisionsUsed: 0,
    costUsd: 0,
    wallClockMs: 1_000,
    outcome: correct === true ? 'succeeded' : 'failed',
    correct,
    failureCause: null,
    qaRan: false,
    qaCaught: 0,
    reviewed: strategy === 'reviewed',
    reviewerBlocks: 0,
    split: 'dev',
    ...change,
  };
}

/** Five dev runs routed `direct`, all correct: enough for the fitted table to judge the bucket. */
function devRuns(): TaskRunRecord[] {
  return ['d1', 'd2', 'd3', 'd4', 'd5'].map((taskId) =>
    record({ taskId, configuration: 'D', outcomeRecord: outcome('direct', true) }),
  );
}

describe('the outcome records of a pass', () => {
  it('takes the outcome record of each C and D run, and counts the runs that carry none', () => {
    const set = outcomesOf([...devRuns(), record({ taskId: 'd6', configuration: 'A' })]);
    expect(set.outcomes).toHaveLength(5);
    expect(set.without).toBe(1);
  });

  it('analyses each router on its own, so the fixed path is never credited with a router’s routes', () => {
    const fixed = record({
      taskId: 'd6',
      outcomeRecord: outcome('reviewed', false, {
        routerVersion: 'fixed',
        decision: {
          routerVersion: 'fixed',
          strategy: 'reviewed',
          insert: { qa: false, planCritique: false, review: true },
          maxRevisions: 2,
          reasons: [],
        },
      }),
    });
    const text = renderOutcomes(outcomesOf([...devRuns(), fixed]));
    expect(text).toContain('fixed: 1 run(s)');
    expect(text).toContain('router@1: 5 run(s)');
    expect(text).toMatch(/direct +n 5, success 5 \(100\.0%\)/);
    // A cell of one run is named as too small to read rather than read.
    expect(text).toMatch(/too small to read: small\/plain\/tested → reviewed \(n=1\)/);
  });

  it('says when a record was never judged by the hidden suite', () => {
    const text = renderOutcomes(outcomesOf([record({ taskId: 'd1', outcomeRecord: outcome('direct', null) })]));
    expect(text).toMatch(/not every record was judged by the hidden suite/);
  });
});

describe('a learned router is fitted from dev records only', () => {
  it('fits a table the learned-router ablation can read', () => {
    const fitted = fitFromRecords(devRuns(), SPLIT);
    expect(fitted.learned.table).toEqual({ 'small/plain/tested': 'direct' });
    const written = JSON.parse(JSON.stringify({ ...fitted.learned, decisions: fitted.decisions })) as unknown;
    expect(parseLearnedTable(written)).toEqual(fitted.learned);
    expect(renderFit(fitted, 5)).toMatch(/small\/plain\/tested +direct +direct 100\.0% of 5 is the best judged here/);
  });

  it('refuses a test-split record, a test task and a held-out task before fitting anything', () => {
    const testSplit = record({ taskId: 'd1', split: 'test', outcomeRecord: outcome('direct', true) });
    expect(() => fitFromRecords([...devRuns(), testSplit], SPLIT)).toThrow(TrainingGuardError);
    const testTask = record({ taskId: 't1', outcomeRecord: outcome('direct', true) });
    expect(() => fitFromRecords([...devRuns(), testTask], SPLIT)).toThrow(TrainingGuardError);
    const heldOut = record({ taskId: 'h1', taskSet: 'heldout-hard', outcomeRecord: outcome('direct', true) });
    expect(() => fitFromRecords([...devRuns(), heldOut], SPLIT)).toThrow(/held-out set/);
  });

  it('refuses records with no outcome record at all rather than writing an empty table', () => {
    expect(() => fitFromRecords([record({ taskId: 'd1', configuration: 'A' })], SPLIT)).toThrow(
      /nothing to fit/,
    );
  });
});
