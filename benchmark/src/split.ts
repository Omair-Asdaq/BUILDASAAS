import { corpusOfSet } from './corpus.js';
import { sha256 } from './hash.js';
import type { RecordedSplit, Task, TaskSet } from './types.js';

/**
 * The split rule in one sentence, recorded next to the split itself so the assignment is reproducible
 * from the seed and the task ids without reading this file.
 */
export const SPLIT_ALGORITHM =
  'group tasks by pattern-pair id (or by task id when there is no pair); split each stratum on its own ' +
  '(the multi-file set is one stratum, every other set together is another); within a stratum, order the ' +
  'groups by sha256(seed + ":" + groupKey) ascending (key breaks a tie); the first round(devFraction * ' +
  'groups), at least 1 and at most groups-1, are dev; every task of a dev group is dev, and the remainder ' +
  'are test';

/**
 * Sets that are ranked among themselves rather than with the rest. A set added after a split was recorded
 * is its own stratum, so adding it can never move an existing task: ranked together, a new task that sorts
 * ahead of a dev task could push that task — already developed against — into the held-out test split.
 */
export const SEPARATE_STRATA: readonly TaskSet[] = ['multi-file'];

function stratumOf(task: Task): string {
  return SEPARATE_STRATA.includes(task.manifest.set) ? task.manifest.set : 'core';
}

export const SPLIT_SEED = 'buildasaas-benchmark-2026-01';
export const DEV_FRACTION = 0.3;

/**
 * The unit of assignment. A repeated-pattern pair is one unit: splitting the pair across dev and test
 * would break the very thing it measures, which is whether the same pattern is applied to a second
 * surface without being shown the patch twice.
 */
function unitKey(task: Task): string {
  // A declared group (a repository or a failure family) is the immutable identity the split honours;
  // a repeated-pattern pair is already a group; otherwise the task id is its own unit, as before. The
  // order matters for the historical corpora: no task there declares `group`, so every recorded split
  // is unchanged.
  return task.manifest.group ?? task.manifest.pairId ?? task.manifest.id;
}

/** The dev/test assignment for one unit: an order-independent function of the seed and the key. */
function rank(seed: string, key: string): string {
  return sha256(`${seed}:${key}`);
}

/** The held-out corpus's rule, recorded beside its split as the benchmark's rule is beside its own. */
export const HELDOUT_SPLIT_ALGORITHM =
  'the held-out corpus is not split: every task is test, and nothing in it is developed against';
/** What a held-out split records as its seed: there is no ranking for a seed to drive. */
export const HELDOUT_SPLIT_SEED = 'none (the held-out corpus is not split)';

/**
 * The semester corpus's rule: **category-stratified**, because a single pool can starve a whole category
 * (the first recorded semester split put zero of twenty policy tasks in dev). Each category (set) is its
 * own stratum; inside it, whole groups — a repository, a failure family, or a repeated-pattern pair —
 * are ordered by `sha256(seed + ":" + groupKey)` and the first `round(devFraction * groups)` become dev,
 * clamped to at least one and at most `groups - 1` so every category is represented on both sides. A
 * category with one group (the capstone) is held out, not put in dev. Whole groups stay together, so no
 * pair or repository is split.
 */
export const SEMESTER_SPLIT_ALGORITHM =
  'category-stratified: one stratum per task set (category); within it, group tasks by `group` (or ' +
  'pairId/id) and order the groups by sha256(seed + ":" + groupKey) ascending (key breaks a tie); the ' +
  'first round(devFraction * groups), at least 1 and at most groups-1, are dev; a category with one ' +
  'group is test; every task of a dev group is dev and the remainder are test';

/** The category-stratified split used by the semester corpus. */
function computeCategorySplit(tasks: readonly Task[], seed: string, devFraction: number): RecordedSplit {
  const categories = new Map<string, Map<string, string[]>>();
  for (const task of tasks) {
    const category = categories.get(task.manifest.set) ?? new Map<string, string[]>();
    categories.set(task.manifest.set, category);
    const key = unitKey(task);
    category.set(key, [...(category.get(key) ?? []), task.manifest.id]);
  }

  const dev: string[] = [];
  const test: string[] = [];
  for (const units of [...categories.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, value]) => value)) {
    const ordered = [...units.keys()].sort((a, b) => {
      const left = rank(seed, a);
      const right = rank(seed, b);
      if (left !== right) {
        return left < right ? -1 : 1;
      }
      return a < b ? -1 : a > b ? 1 : 0;
    });
    // One group is held out: the capstone (and any single-group category) must not be developed against.
    const requested = ordered.length === 1 ? 0 : Math.round(ordered.length * devFraction);
    const devUnits = ordered.length === 1 ? 0 : Math.max(1, Math.min(ordered.length - 1, requested));
    const devKeys = new Set(ordered.slice(0, devUnits));
    for (const [key, ids] of units) {
      (devKeys.has(key) ? dev : test).push(...ids);
    }
  }

  return {
    seed,
    devFraction,
    algorithm: SEMESTER_SPLIT_ALGORITHM,
    dev: dev.sort(),
    test: test.sort(),
  };
}

/**
 * The split of one corpus's tasks. The benchmark's own corpus is split by the rule above; the held-out
 * corpus is all test (`corpus.ts`). A list holding tasks of both corpora is refused: one split, one corpus.
 */
export function computeSplit(
  tasks: readonly Task[],
  options: { seed?: string; devFraction?: number } = {},
): RecordedSplit {
  const corpora = new Set(tasks.map((task) => corpusOfSet(task.manifest.set)));
  if (corpora.size > 1) {
    throw new Error('a split covers one corpus, and these tasks come from both the benchmark and the held-out set');
  }
  if (corpora.has('heldout')) {
    return {
      seed: HELDOUT_SPLIT_SEED,
      devFraction: 0,
      algorithm: HELDOUT_SPLIT_ALGORITHM,
      dev: [],
      test: tasks.map((task) => task.manifest.id).sort(),
    };
  }
  const seed = options.seed ?? SPLIT_SEED;
  const devFraction = options.devFraction ?? DEV_FRACTION;
  if (!(devFraction > 0 && devFraction < 1)) {
    throw new Error(`devFraction must be strictly between 0 and 1, got ${String(devFraction)}`);
  }

  // The semester corpus is category-stratified; the historical corpora keep the recorded rule exactly.
  if (corpora.has('semester')) {
    return computeCategorySplit(tasks, seed, devFraction);
  }

  const strata = new Map<string, Map<string, string[]>>();
  for (const task of tasks) {
    const units = strata.get(stratumOf(task)) ?? new Map<string, string[]>();
    strata.set(stratumOf(task), units);
    const key = unitKey(task);
    units.set(key, [...(units.get(key) ?? []), task.manifest.id]);
  }

  const dev: string[] = [];
  const test: string[] = [];
  for (const units of strata.values()) {
    const ordered = [...units.keys()].sort((a, b) => {
      const left = rank(seed, a);
      const right = rank(seed, b);
      if (left !== right) {
        return left < right ? -1 : 1;
      }
      return a < b ? -1 : a > b ? 1 : 0;
    });

    const requested = Math.round(ordered.length * devFraction);
    const devUnits = ordered.length <= 1 ? ordered.length : Math.max(1, Math.min(ordered.length - 1, requested));
    const devKeys = new Set(ordered.slice(0, devUnits));
    for (const [key, ids] of units) {
      (devKeys.has(key) ? dev : test).push(...ids);
    }
  }

  return {
    seed,
    devFraction,
    algorithm: SPLIT_ALGORITHM,
    dev: dev.sort(),
    test: test.sort(),
  };
}

export interface SplitCheck {
  ok: boolean;
  problems: readonly string[];
}

/**
 * Verify a *recorded* split against the tasks on disk. A recorded split that no longer matches the
 * corpus is not a split — it is a stale claim, and it is refused rather than recomputed silently.
 */
export function verifySplit(recorded: RecordedSplit, tasks: readonly Task[]): SplitCheck {
  const problems: string[] = [];
  const recomputed = computeSplit(tasks, { seed: recorded.seed, devFraction: recorded.devFraction });

  const onDisk = new Set(tasks.map((task) => task.manifest.id));
  const assigned = [...recorded.dev, ...recorded.test];
  if (assigned.length !== new Set(assigned).size) {
    problems.push('a task appears in both splits or twice in one');
  }
  for (const id of assigned) {
    if (!onDisk.has(id)) {
      problems.push(`the recorded split names a task that is not on disk: ${id}`);
    }
  }
  for (const id of onDisk) {
    if (!assigned.includes(id)) {
      problems.push(`task on disk is in neither split: ${id}`);
    }
  }

  for (const task of tasks) {
    const pairId = task.manifest.pairId;
    if (pairId === undefined) {
      continue;
    }
    const members = tasks.filter((other) => other.manifest.pairId === pairId).map((other) => other.manifest.id);
    const inDev = members.filter((id) => recorded.dev.includes(id)).length;
    if (inDev !== 0 && inDev !== members.length) {
      problems.push(`the repeated-pattern pair "${pairId}" is split across dev and test: ${members.join(', ')}`);
    }
  }

  if (recomputed.dev.join(',') !== [...recorded.dev].sort().join(',')) {
    problems.push(
      `the recorded dev split is not what the algorithm yields: recorded [${recorded.dev.join(', ')}] vs ` +
        `computed [${recomputed.dev.join(', ')}]`,
    );
  }
  if (recomputed.test.join(',') !== [...recorded.test].sort().join(',')) {
    problems.push(
      `the recorded test split is not what the algorithm yields: recorded [${recorded.test.join(', ')}] vs ` +
        `computed [${recomputed.test.join(', ')}]`,
    );
  }
  if (recorded.algorithm !== recomputed.algorithm) {
    problems.push('the recorded algorithm does not match the one this harness implements');
  }

  return { ok: problems.length === 0, problems };
}
