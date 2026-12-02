import { assertRunAuthorised, TestSplitNotAuthorisedError, type RunAuthorisation } from './freeze.js';
import { verifyChecksums } from './checksums.js';
import { summarize, type BenchmarkReport } from './reporter.js';
import type { Executor } from './executors.js';
import type { AcceptanceScore, Scorer } from './live-executor.js';
import { SPLIT_NAMES, type ChecksumManifest, type RecordedSplit, type SplitName, type Task, type TaskRunRecord, type TaskSet, type ResolvedConfiguration } from './types.js';

/**
 * The corpus and the split disagree, so nothing is run. A task that is in neither split would be
 * silently excluded from every rate the reporter prints.
 */
export class CorpusSplitMismatchError extends Error {
  override readonly name = 'CorpusSplitMismatchError';
}

/** The executor returned a record that is not the run it was asked for. */
export class RecordMismatchError extends Error {
  override readonly name = 'RecordMismatchError';
}

export interface RunOptions {
  benchmarkRoot: string;
  tasks: readonly Task[];
  split: RecordedSplit;
  splitName: string;
  configuration: ResolvedConfiguration;
  repeats: number;
  executor: Executor;
  /** Named in the report, so a synthetic run can never be mistaken for a model result. */
  executorLabel: string;
  /** The owner's explicit confirmation. Never defaulted to true anywhere. */
  confirmed: boolean;
  checksums: ChecksumManifest | null;
  /**
   * The hidden acceptance suite. When supplied it runs **after the executor returns** for each run,
   * so the executor — and every prompt and workspace it produced — never had access to the answer key.
   */
  scorer?: Scorer;
  now: () => string;
  /**
   * Only the tasks of these sets, within the split. The checksums are still verified over the whole
   * corpus, so a test run over one set cannot hide an edit to another.
   */
  sets?: readonly TaskSet[];
  /**
   * Only these task ids, within the split and the selected sets. Used for a scoped re-run of named
   * tasks; an id that is not in the split (or not in `sets`) is refused rather than silently dropped.
   */
  taskIds?: readonly string[];
  /**
   * Told of each record as soon as it is scored, so a pass that is cut short (a crash, a provider that
   * stops answering) keeps what it measured rather than losing it with the process.
   */
  onRecord?: (record: TaskRunRecord) => void;
}

export interface RunResult {
  records: readonly TaskRunRecord[];
  report: BenchmarkReport;
  authorisation: RunAuthorisation;
}

/**
 * Fold the hidden acceptance verdict into the record. A skip is not a pass, and a run whose
 * requirement was not met is not a success — whatever the agent path declared about itself.
 *
 * The other direction is counted too: work the hidden suite accepts, in a run that did not declare
 * success, is a correct change the run's own checks or review blocked
 * (`verification.correctChangesWronglyBlocked`). It is measured here, where both verdicts are known,
 * rather than asserted by an executor that cannot see the suite.
 */
export function applyScore(record: TaskRunRecord, score: AcceptanceScore): TaskRunRecord {
  const satisfied = score.passed && !score.skipped;
  const blocked = satisfied && record.outcome !== 'succeeded' ? 1 : 0;
  // An injected fault is caught exactly when the hidden suite — the only judge that looked at the code
  // against the fault — accepts it. Counted here rather than by the executor, which cannot see the
  // suite: the executor's own counter was keyed on a set name the semester corpus does not use, and
  // reconciling it later would let `injectedFaults > faultsCaught` contradict a passing acceptance.
  // A skipped suite caught nothing, and says so by leaving both at zero.
  const faultSet = record.taskSet.replace(/^semester-/u, '') === 'injected-fault';
  const faultVerdict = faultSet && !score.skipped
    ? { injectedFaults: 1, faultsCaught: satisfied ? 1 : 0 }
    : {};
  return {
    ...record,
    acceptance: { passed: score.passed, skipped: score.skipped, detail: score.detail },
    requirementSatisfied: satisfied,
    outcome: record.outcome === 'succeeded' && !satisfied ? 'failed' : record.outcome,
    verification: {
      ...record.verification,
      ...faultVerdict,
      correctChangesBlocked: Math.max(record.verification.correctChangesBlocked, blocked),
    },
    // The outcome record keeps the run's own end state; the hidden suite's verdict is its `correct`, and a
    // suite that did not run leaves it `null` rather than a failure.
    ...(record.outcomeRecord === undefined
      ? {}
      : { outcomeRecord: { ...record.outcomeRecord, correct: score.skipped ? null : score.passed } }),
  };
}

/**
 * Run one configuration over one split.
 *
 * The authorisation check happens **before the first task**, so a refused test run costs nothing and
 * leaves no partial results behind. Nothing here reads the test split: the selection is
 * `split[splitName]`, and a test selection is refused unless it is frozen and confirmed.
 *
 * Every task gets its first repeat before any task gets its second, so a pass cut short leaves whole
 * repeats behind, and configurations stopped at different points still compare task for task.
 */
export async function runSplit(options: RunOptions): Promise<RunResult> {
  if (!SPLIT_NAMES.includes(options.splitName as SplitName)) {
    throw new CorpusSplitMismatchError(`unknown split "${options.splitName}"; expected dev or test`);
  }
  const splitName = options.splitName as SplitName;
  if (!Number.isInteger(options.repeats) || options.repeats < 1) {
    throw new CorpusSplitMismatchError(`repeats must be an integer >= 1, got ${String(options.repeats)}`);
  }

  // A test run is authorised from the *recorded* checksum manifest, so an edited held-out task with an
  // untouched `checksums.json`/`FREEZE.json` would otherwise still run as "frozen". The corpus on disk is
  // re-verified here, before authorisation, so the freeze means what it claims. A `null` manifest cannot
  // be verified — a test run needs one — and `assertRunAuthorised` refuses it below for exactly that.
  if (splitName === 'test' && options.checksums !== null) {
    const verified = verifyChecksums(options.checksums, options.tasks, options.split);
    if (!verified.ok) {
      throw new TestSplitNotAuthorisedError(verified.problems);
    }
  }

  const authorisation = assertRunAuthorised({
    splitName,
    repeats: options.repeats,
    confirmed: options.confirmed,
    benchmarkRoot: options.benchmarkRoot,
    checksums: options.checksums,
  });

  const selected = new Set(options.split[splitName]);
  const assigned = new Set([...options.split.dev, ...options.split.test]);
  for (const task of options.tasks) {
    if (!assigned.has(task.manifest.id)) {
      throw new CorpusSplitMismatchError(
        `task ${task.manifest.id} is in neither the dev nor the test split; it would be silently excluded`,
      );
    }
  }

  const requested =
    options.taskIds === undefined ? null : new Set(options.taskIds);
  if (requested !== null) {
    const outsideSplit = [...requested].filter((id) => !selected.has(id));
    if (outsideSplit.length > 0) {
      throw new CorpusSplitMismatchError(
        `requested task(s) are not in the ${splitName} split: ${outsideSplit.join(', ')}`,
      );
    }
    if (options.sets !== undefined) {
      const setOf = new Map(options.tasks.map((task) => [task.manifest.id, task.manifest.set]));
      const outsideSets = [...requested].filter((id) => !options.sets?.includes(setOf.get(id) as TaskSet));
      if (outsideSets.length > 0) {
        throw new CorpusSplitMismatchError(
          `requested task(s) are not in the selected set(s): ${outsideSets.join(', ')}`,
        );
      }
    }
  }

  const tasks = options.tasks.filter(
    (task) =>
      selected.has(task.manifest.id) &&
      (options.sets === undefined || options.sets.includes(task.manifest.set)) &&
      (requested === null || requested.has(task.manifest.id)),
  );
  // A filter that selects nothing is a mistake to refuse; an empty corpus is the caller's to report.
  if (tasks.length === 0 && options.sets !== undefined) {
    throw new CorpusSplitMismatchError(`no task of the ${splitName} split is in the set(s) ${options.sets.join(', ')}`);
  }
  const records: TaskRunRecord[] = [];
  for (let repeat = 0; repeat < options.repeats; repeat += 1) {
    for (const task of tasks) {
      const record = await options.executor({
        task,
        configuration: options.configuration,
        repeat,
        seed: options.split.seed,
        split: splitName,
      });
      if (record.taskId !== task.manifest.id || record.configuration !== options.configuration.id || record.repeat !== repeat) {
        throw new RecordMismatchError(
          `the executor returned a record for ${record.taskId} / ${record.configuration} / repeat ` +
            `${String(record.repeat)} when asked for ${task.manifest.id} / ${options.configuration.id} / repeat ${String(repeat)}`,
        );
      }
      const scored = options.scorer === undefined ? record : applyScore(record, await options.scorer({ task, record }));
      records.push(scored);
      options.onRecord?.(scored);
    }
  }

  const report = summarize(records, {
    split: splitName,
    seed: options.split.seed,
    executor: options.executorLabel,
    generatedAt: options.now(),
  });

  return { records, report, authorisation };
}
