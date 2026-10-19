import { describe, expect, it } from 'vitest';

import { comparePaired, judgeCriteria, signTestPValue, UnpairedComparisonError } from './compare.js';
import { record } from './fixtures.js';
import type { ConfigurationId, TaskRunRecord } from './types.js';

function runs(
  configuration: ConfigurationId,
  taskId: string,
  outcomes: readonly boolean[],
): TaskRunRecord[] {
  return outcomes.map((passed, repeat) =>
    record({
      taskId,
      configuration,
      repeat,
      outcome: passed ? 'succeeded' : 'failed',
      acceptance: { passed, skipped: false, detail: null },
    }),
  );
}

describe('the paired comparison', () => {
  it('compares per-task success rates, so the mean equals taskSuccess', () => {
    const a = [...runs('A', 't1', [true, true, false]), ...runs('A', 't2', [false, false, false])];
    const c = [...runs('C', 't1', [true, true, true]), ...runs('C', 't2', [true, false, false])];
    const result = comparePaired(a, c);

    expect(result.left).toBe('A');
    expect(result.right).toBe('C');
    expect(result.leftRate).toBeCloseTo(1 / 3);
    expect(result.rightRate).toBeCloseTo(2 / 3);
    expect(result.difference).toBeCloseTo(1 / 3);
    expect(result.ratio).toBeCloseTo(2);
    expect(result.tasks.map((task) => [task.taskId, task.leftRuns, task.rightRuns])).toEqual([
      ['t1', 3, 3],
      ['t2', 3, 3],
    ]);
  });

  it('gives a reproducible bootstrap interval that contains the difference', () => {
    const a = ['t1', 't2', 't3', 't4', 't5', 't6'].flatMap((id, index) =>
      runs('A', id, [index % 2 === 0]),
    );
    const c = ['t1', 't2', 't3', 't4', 't5', 't6'].flatMap((id) => runs('C', id, [true]));
    const first = comparePaired(a, c, { seed: 's', resamples: 2000 });
    const again = comparePaired(a, c, { seed: 's', resamples: 2000 });

    expect(first.bootstrap).toEqual(again.bootstrap);
    expect(first.difference).toBeCloseTo(0.5);
    expect(first.bootstrap.low).toBeLessThanOrEqual(first.difference);
    expect(first.bootstrap.high).toBeGreaterThanOrEqual(first.difference);
    expect(first.bootstrap.low).toBeGreaterThanOrEqual(0);
    expect(first.bootstrap.high).toBeLessThanOrEqual(1);
  });

  it('collapses the interval when every task moved by the same amount', () => {
    const a = ['t1', 't2', 't3'].flatMap((id) => runs('A', id, [false]));
    const c = ['t1', 't2', 't3'].flatMap((id) => runs('C', id, [true]));
    const result = comparePaired(a, c, { resamples: 500 });
    expect(result.bootstrap.low).toBe(1);
    expect(result.bootstrap.high).toBe(1);
    expect(result.signTest).toEqual({ rightBetter: 3, leftBetter: 0, ties: 0, pValue: 0.25 });
  });

  it('counts ties apart from the sign test', () => {
    const a = [...runs('A', 't1', [true]), ...runs('A', 't2', [false]), ...runs('A', 't3', [true])];
    const c = [...runs('C', 't1', [true]), ...runs('C', 't2', [true]), ...runs('C', 't3', [false])];
    expect(comparePaired(a, c).signTest).toEqual({
      rightBetter: 1,
      leftBetter: 1,
      ties: 1,
      pValue: 1,
    });
  });

  it('refuses a task one configuration never ran, and a side mixing configurations', () => {
    const a = runs('A', 't1', [true]);
    const c = [...runs('C', 't1', [true]), ...runs('C', 't2', [true])];
    expect(() => comparePaired(a, c)).toThrow(UnpairedComparisonError);
    expect(() => comparePaired(a, c)).toThrow(/t2/);
    expect(() =>
      comparePaired([...a, ...runs('B', 't1', [true])], runs('C', 't1', [true])),
    ).toThrow(/one configuration/);
  });
});

describe('judging pre-registered criteria', () => {
  // Six tasks: A passes half, C passes all, so the difference is +50 pp and its interval sits above zero.
  const a = ['t1', 't2', 't3', 't4', 't5', 't6'].flatMap((id, index) => runs('A', id, [index % 2 === 0]));
  const c = ['t1', 't2', 't3', 't4', 't5', 't6'].flatMap((id) => runs('C', id, [true]));
  const result = comparePaired(a, c, { seed: 's', resamples: 2000 });

  it('meets a minimum difference at or above it, and misses it below', () => {
    expect(judgeCriteria(result, { minDifference: 0.5 }).difference).toBe('met');
    expect(judgeCriteria(result, { minDifference: -0.03 }).difference).toBe('met');
    expect(judgeCriteria(result, { minDifference: 0.51 }).difference).toBe('not met');
    expect(judgeCriteria(result, {}).difference).toBeNull();
  });

  it('meets a lower-bound criterion only strictly above its value', () => {
    expect(judgeCriteria(result, { lowerBoundAbove: 0 }).lowerBound).toBe('met');
    const level = comparePaired(runs('A', 't1', [true]), runs('C', 't1', [true]), { resamples: 100 });
    expect(level.bootstrap.low).toBe(0);
    expect(judgeCriteria(level, { lowerBoundAbove: 0 }).lowerBound).toBe('not met');
  });

  it('reports every criterion not measurable when the left rate is at the ceiling', () => {
    const high = comparePaired(runs('A', 't1', [true, true, true]), runs('C', 't1', [true, true, true]), {
      resamples: 100,
    });
    expect(judgeCriteria(high, { minDifference: 0.1, lowerBoundAbove: 0, ceiling: 0.85 })).toEqual({
      difference: 'not measurable',
      lowerBound: 'not measurable',
      ceilingReached: true,
    });
    expect(judgeCriteria(result, { minDifference: 0.1, ceiling: 0.85 })).toEqual({
      difference: 'met',
      lowerBound: null,
      ceilingReached: false,
    });
  });
});

describe('the sign test', () => {
  it('is the two-sided exact binomial against one half', () => {
    expect(signTestPValue(5, 5)).toBeCloseTo(0.0625);
    expect(signTestPValue(0, 5)).toBeCloseTo(0.0625);
    expect(signTestPValue(9, 10)).toBeCloseTo(22 / 1024);
    expect(signTestPValue(3, 6)).toBe(1);
    expect(signTestPValue(0, 0)).toBe(1);
  });
});
