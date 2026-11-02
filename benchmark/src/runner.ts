import { assertRunAuthorised, TestSplitNotAuthorisedError, type RunAuthorisation } from './freeze.js';
import { verifyChecksums } from './checksums.js';
import { summarize, type BenchmarkReport } from './reporter.js';
import type { Executor, RunInput } from './executors.js';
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
  /**
   * Run only this repeat (0-based) of the `repeats` the run is authorised for. A final run over several
   * configurations is ordered repeat-major across them (every configuration's repeat 0 before any repeat 1)
   * by passes of one repeat each; the authorisation still counts the repeats the protocol requires.
   */
  onlyRepeat?: number;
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
   * Told of each record as soon as it is scored, so a pass that is cut short (a crash, a provider that
   * stops answering) keeps what it measured rather than losing it with the process.
   */
  onRecord?: (record: TaskRunRecord) => void;
  /**
   * Two-phase accounting around each run, for callers that must mark a live attempt before it can
   * spend: `onAttemptStart` runs before the executor, and `onAttemptEnd` runs exactly once per start —
   * after the record was scored, or with `record: null` when the run threw. A caller that leaves an
   * intent open makes a crash indistinguishable from a run still in progress, so both are closed here.
   */
  onAttemptStart?: (input: RunInput) => void;
  onAttemptEnd?: (input: RunInput, outcome: RunAttemptOutcome) => void;
}

/** What one run produced when its two-phase accounting hook fired. */
export interface RunAttemptOutcome {
  /** The scored record, or `null` when the run threw before one existed. */
  record: TaskRunRecord | null;
  /** The error the run threw, or `null`. */
  error: unknown;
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
  return {
    ...record,
    acceptance: { passed: score.passed, skipped: score.skipped, detail: score.detail },
    requirementSatisfied: satisfied,
    outcome: record.outcome === 'succeeded' && !satisfied ? 'failed' : record.outcome,
    verification: {
      ...record.verification,
      correctChangesBlocked: Math.max(record.verification.correctChangesBlocked, blocked),
    },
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
  const only = options.onlyRepeat;
  if (only !== undefined && (!Number.isInteger(only) || only < 0 || only >= options.repeats)) {
    throw new CorpusSplitMismatchError(
      `the repeat to run must be an integer from 0 to ${String(options.repeats - 1)}, got ${String(only)}`,
    );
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

  const tasks = options.tasks.filter(
    (task) => selected.has(task.manifest.id) && (options.sets === undefined || options.sets.includes(task.manifest.set)),
  );
  // A filter that selects nothing is a mistake to refuse; an empty corpus is the caller's to report.
  if (tasks.length === 0 && options.sets !== undefined) {
    throw new CorpusSplitMismatchError(`no task of the ${splitName} split is in the set(s) ${options.sets.join(', ')}`);
  }
  const records: TaskRunRecord[] = [];
  for (let repeat = 0; repeat < options.repeats; repeat += 1) {
    if (only !== undefined && repeat !== only) {
      continue;
    }
    for (const task of tasks) {
      const input = {
        task,
        configuration: options.configuration,
        repeat,
        seed: options.split.seed,
        split: splitName,
      };
      // Before the executor: a live path records its intent here, so a process killed inside the run
      // leaves a mark that refuses the next pass instead of a ledger that looks complete.
      options.onAttemptStart?.(input);
      let scored: TaskRunRecord | null = null;
      // Boxed, so a thrown `null` or `undefined` is still a failure rather than an absent one.
      let failure: { error: unknown } | null = null;
      try {
        const record = await options.executor(input);
        if (record.taskId !== task.manifest.id || record.configuration !== options.configuration.id || record.repeat !== repeat) {
          throw new RecordMismatchError(
            `the executor returned a record for ${record.taskId} / ${record.configuration} / repeat ` +
              `${String(record.repeat)} when asked for ${task.manifest.id} / ${options.configuration.id} / repeat ${String(repeat)}`,
          );
        }
        scored = options.scorer === undefined ? record : applyScore(record, await options.scorer({ task, record }));
        records.push(scored);
        options.onRecord?.(scored);
      } catch (error) {
        failure = { error };
      }
      // Exactly once, whether the run produced a record or threw. A throw from this hook is the
      // caller's own refusal (an incomplete usage stops the pass), and the ledger is already written.
      options.onAttemptEnd?.(input, { record: scored, error: failure === null ? null : failure.error });
      if (failure !== null) {
        throw failure.error instanceof Error ? failure.error : new Error(String(failure.error));
      }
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
