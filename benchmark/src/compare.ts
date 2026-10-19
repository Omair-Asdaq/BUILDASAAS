import { sha256 } from './hash.js';
import { runSucceeded } from './metrics.js';
import type { TaskRunRecord } from './types.js';

/**
 * The paired comparison of two configurations over the same tasks (Phase 3 statistics).
 *
 * The unit is the **task**, not the run: each task's success rate under each configuration is the
 * fraction of its runs that succeeded (`runSucceeded`, the same predicate as `taskSuccess`), and the
 * difference is taken task by task. With the same number of repeats per task the mean of the per-task
 * rates is exactly `taskSuccess`, so the headline number here and the report's agree.
 *
 * Two things this does not do: it does not pool runs as if they were independent tasks (the repeats of
 * one task are correlated, and treating them as separate samples would shrink the interval dishonestly),
 * and it does not compare a configuration over tasks the other never ran — an unpaired task is refused.
 */
export interface TaskPair {
  taskId: string;
  left: number;
  right: number;
  leftRuns: number;
  rightRuns: number;
}

export interface PairedComparison {
  left: string;
  right: string;
  tasks: TaskPair[];
  leftRate: number;
  rightRate: number;
  /** `rightRate - leftRate`, in success-rate units (0.40 is forty percentage points). */
  difference: number;
  /** `rightRate / leftRate`, or `null` when the left rate is 0. */
  ratio: number | null;
  bootstrap: { low: number; high: number; resamples: number; seed: string };
  signTest: { rightBetter: number; leftBetter: number; ties: number; pValue: number };
}

/** A pre-registered criterion's verdict. "Not measurable" is neither: the data cannot say. */
export type CriterionVerdict = 'met' | 'not met' | 'not measurable';

/** Criteria fixed before a run, in success-rate units (0.10 is ten percentage points). */
export interface PreRegisteredCriteria {
  /** The least `right - left` difference that meets it; negative for non-inferiority (-0.03). */
  minDifference?: number;
  /** The value the bootstrap interval's lower bound must exceed, strictly (0: the interval excludes zero). */
  lowerBoundAbove?: number;
  /**
   * The left rate at or above which the criteria cannot be measured: a baseline that near the top leaves no
   * room for the difference they ask for, so a miss would say nothing about the right side.
   */
  ceiling?: number;
}

export interface CriteriaVerdicts {
  /** `null` when the criterion was not set. */
  difference: CriterionVerdict | null;
  lowerBound: CriterionVerdict | null;
  ceilingReached: boolean;
}

/** Rates are means of task fractions; this keeps a boundary value from flipping on the last bit. */
const EPSILON = 1e-12;

/**
 * A comparison judged against criteria written before it was run. The rules are the pre-registration's
 * (`docs/EVALUATION-BENCHMARK.md`), applied here so a verdict is computed, not read off by eye: a
 * difference meets at or above its minimum, a lower bound meets only strictly above its value, and a
 * baseline at the ceiling makes every criterion "not measurable".
 */
export function judgeCriteria(result: PairedComparison, criteria: PreRegisteredCriteria): CriteriaVerdicts {
  const ceilingReached = criteria.ceiling !== undefined && result.leftRate >= criteria.ceiling - EPSILON;
  const verdict = (met: boolean): CriterionVerdict => (ceilingReached ? 'not measurable' : met ? 'met' : 'not met');
  return {
    difference:
      criteria.minDifference === undefined ? null : verdict(result.difference >= criteria.minDifference - EPSILON),
    lowerBound:
      criteria.lowerBoundAbove === undefined ? null : verdict(result.bootstrap.low > criteria.lowerBoundAbove + EPSILON),
    ceilingReached,
  };
}

export class UnpairedComparisonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnpairedComparisonError';
  }
}

function ratesByTask(
  records: readonly TaskRunRecord[],
): Map<string, { successes: number; runs: number }> {
  const rates = new Map<string, { successes: number; runs: number }>();
  for (const record of records) {
    const entry = rates.get(record.taskId) ?? { successes: 0, runs: 0 };
    entry.runs += 1;
    entry.successes += runSucceeded(record) ? 1 : 0;
    rates.set(record.taskId, entry);
  }
  return rates;
}

function configurationOf(records: readonly TaskRunRecord[], side: string): string {
  const ids = [...new Set(records.map((record) => record.configuration))];
  const [only] = ids;
  if (ids.length !== 1 || only === undefined) {
    throw new UnpairedComparisonError(
      `the ${side} side must be one configuration, found ${ids.length === 0 ? 'none' : ids.join(', ')}`,
    );
  }
  return only;
}

/** A deterministic generator (mulberry32) seeded from a string, so an interval can be reproduced. */
function seededRandom(seed: string): () => number {
  let state = Number.parseInt(sha256(seed).slice(0, 8), 16) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mean(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0) / values.length;
}

/** The value at fraction `q` of the sorted values, by linear interpolation between closest ranks. */
function quantile(sorted: readonly number[], q: number): number {
  const position = (sorted.length - 1) * q;
  const below = sorted[Math.floor(position)] ?? 0;
  const above = sorted[Math.ceil(position)] ?? below;
  return below + (above - below) * (position - Math.floor(position));
}

/** Two-sided exact binomial test of `k` successes in `n` trials against p = 0.5. */
export function signTestPValue(k: number, n: number): number {
  if (n === 0) {
    return 1;
  }
  const tail = Math.min(k, n - k);
  let probability = 0;
  let coefficient = 1;
  for (let i = 0; i <= tail; i += 1) {
    if (i > 0) {
      coefficient = (coefficient * (n - i + 1)) / i;
    }
    probability += coefficient;
  }
  return Math.min(1, (2 * probability) / 2 ** n);
}

export function comparePaired(
  leftRecords: readonly TaskRunRecord[],
  rightRecords: readonly TaskRunRecord[],
  options: { resamples?: number; seed?: string } = {},
): PairedComparison {
  const left = configurationOf(leftRecords, 'left');
  const right = configurationOf(rightRecords, 'right');
  const leftRates = ratesByTask(leftRecords);
  const rightRates = ratesByTask(rightRecords);
  const unpaired = [
    ...[...leftRates.keys()].filter((id) => !rightRates.has(id)),
    ...[...rightRates.keys()].filter((id) => !leftRates.has(id)),
  ];
  if (unpaired.length > 0) {
    throw new UnpairedComparisonError(
      `a task was run by one configuration and not the other: ${unpaired.sort().join(', ')}`,
    );
  }

  const tasks: TaskPair[] = [...leftRates.keys()].sort().map((taskId) => {
    const l = leftRates.get(taskId) ?? { successes: 0, runs: 1 };
    const r = rightRates.get(taskId) ?? { successes: 0, runs: 1 };
    return {
      taskId,
      left: l.successes / l.runs,
      right: r.successes / r.runs,
      leftRuns: l.runs,
      rightRuns: r.runs,
    };
  });
  if (tasks.length === 0) {
    throw new UnpairedComparisonError('there is no task to compare');
  }
  const differences = tasks.map((task) => task.right - task.left);
  const leftRate = mean(tasks.map((task) => task.left));
  const rightRate = mean(tasks.map((task) => task.right));

  // Percentile bootstrap over tasks: resample the tasks with replacement, keep each task's pair together.
  const resamples = options.resamples ?? 10_000;
  const seed = options.seed ?? 'buildasaas-compare';
  const random = seededRandom(seed);
  const means: number[] = [];
  for (let b = 0; b < resamples; b += 1) {
    let total = 0;
    for (let i = 0; i < differences.length; i += 1) {
      total += differences[Math.floor(random() * differences.length)] ?? 0;
    }
    means.push(total / differences.length);
  }
  means.sort((a, b) => a - b);

  const rightBetter = differences.filter((d) => d > 0).length;
  const leftBetter = differences.filter((d) => d < 0).length;
  return {
    left,
    right,
    tasks,
    leftRate,
    rightRate,
    difference: rightRate - leftRate,
    ratio: leftRate === 0 ? null : rightRate / leftRate,
    bootstrap: { low: quantile(means, 0.025), high: quantile(means, 0.975), resamples, seed },
    signTest: {
      rightBetter,
      leftBetter,
      ties: differences.length - rightBetter - leftBetter,
      pValue: signTestPValue(rightBetter, rightBetter + leftBetter),
    },
  };
}
