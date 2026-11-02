import { join } from 'node:path';

import type { Executor } from './executors.js';
import { isDirectory } from './hash.js';
import type { Scorer } from './live-executor.js';
import { loadTasks } from './manifest.js';
import { renderReport, writeReports } from './reporter.js';
import type { BenchmarkReport } from './reporter.js';
import { runSplit, type RunOptions } from './runner.js';
import type { RecordedSplit, ResolvedConfiguration, Task, TaskRunRecord } from './types.js';

/**
 * The calibration corner.
 *
 * A benchmark whose every number is 0 cannot say whether the pipeline is broken or the model is bad.
 * This is the smallest task a correct implementation can be asked to do — add one file, one line — and
 * it lives **outside `tasks/`**, so the split, the checksum manifest and the freeze marker never see
 * it and it enters no scored metric. Its result is reported on its own, by `calibrate`, and it answers
 * exactly one question: can this harness record a passing run at all?
 *
 * It reuses `loadTasks`, `runSplit` and the hidden-suite scorer unchanged. A task that could only be
 * scored by different code would answer a question about that code, not about the harness.
 */
export const CALIBRATION_DIR = 'calibration';

/** The seed recorded on a calibration run. It is not the benchmark's split seed, deliberately. */
export const CALIBRATION_SEED = 'calibration';

/**
 * The algorithm line this split records: every calibration task is dev, nothing is held out, and no
 * task here is in the benchmark's own dev or test split. `devFraction` is 1 for the same reason — this
 * is a record of what ran, and `computeSplit` is never asked to recompute it.
 */
export const CALIBRATION_ALGORITHM =
  'calibration: every task under benchmark/calibration/tasks runs, nothing is held out, and no task ' +
  'here is in the dev or test split';

/** The calibration corpus is missing or malformed. Never repaired, never skipped. */
export class CalibrationCorpusError extends Error {
  override readonly name = 'CalibrationCorpusError';
}

export function calibrationRoot(benchmarkRoot: string): string {
  return join(benchmarkRoot, CALIBRATION_DIR);
}

/** The calibration tasks, through the same fail-closed loader the scored corpus uses. */
export function loadCalibrationTasks(benchmarkRoot: string): Task[] {
  const root = calibrationRoot(benchmarkRoot);
  if (!isDirectory(join(root, 'tasks'))) {
    throw new CalibrationCorpusError(
      `${join(root, 'tasks')} is missing: the calibration corpus is what tells a broken pipeline apart ` +
        'from a model that cannot solve a task',
    );
  }
  return loadTasks(root);
}

/** The split a calibration run records: one dev unit per task, and no test side at all. */
export function calibrationSplit(tasks: readonly Task[]): RecordedSplit {
  return {
    seed: CALIBRATION_SEED,
    devFraction: 1,
    algorithm: CALIBRATION_ALGORITHM,
    dev: tasks.map((task) => task.manifest.id).sort(),
    test: [],
  };
}

export interface CalibrationOptions {
  benchmarkRoot: string;
  tasks: readonly Task[];
  configuration: ResolvedConfiguration;
  executor: Executor;
  /** Named in the report, so a calibration run is never read as one of the configurations' numbers. */
  executorLabel: string;
  scorer?: Scorer;
  /** Where `results.json` and `summary.json` are written. */
  outDir: string;
  now: () => string;
  /**
   * Two-phase accounting, forwarded to `runSplit` unchanged: the calibration run is a live run, so it
   * records its intent before the first call like any other.
   */
  onAttemptStart?: RunOptions['onAttemptStart'];
  onAttemptEnd?: RunOptions['onAttemptEnd'];
}

export interface CalibrationResult {
  records: readonly TaskRunRecord[];
  report: BenchmarkReport;
  /** True only when every calibration run satisfied its acceptance. */
  passed: boolean;
  /** The one-line answer, whether or not it is the answer someone hoped for. */
  verdict: string;
  resultsPath: string;
  summaryPath: string;
}

/**
 * The verdict, in the record's own words. A pass is stated as what it proves; a failure names the run
 * and the reason *that run* gave — its own `nullReason` where it produced no result, the hidden suite's
 * report where it produced one and the requirement still failed.
 */
export function calibrationVerdict(records: readonly TaskRunRecord[], passed: boolean): string {
  if (records.length === 0) {
    return 'calibration: no run was recorded — the corpus selected no task, which proves nothing';
  }
  if (passed) {
    return (
      `calibration: PASSED — ${String(records.length)} of ${String(records.length)} run(s) satisfied ` +
      'their acceptance, so this harness can record a pass. It says nothing about a scored task.'
    );
  }
  const failed = records.filter((record) => !record.requirementSatisfied);
  const reasons = failed
    .map(
      (record) =>
        `${record.taskId} / ${record.configuration} / repeat ${String(record.repeat)}: ${
          record.nullReason ??
          record.acceptance.detail ??
          'the run recorded neither a reason nor an acceptance report'
        }`,
    )
    .join('; ');
  return (
    `calibration: NO PASS — ${String(failed.length)} of ${String(records.length)} run(s) failed the ` +
    `smallest change there is, so every 0 over the scored sets is uninterpretable until this passes. ${reasons}`
  );
}

/**
 * Run the calibration task(s) once each. One repeat, one configuration: the question is whether a pass
 * can be recorded at all, not how often.
 */
export async function runCalibration(options: CalibrationOptions): Promise<CalibrationResult> {
  const tasks = options.tasks;
  const result = await runSplit({
    benchmarkRoot: options.benchmarkRoot,
    tasks,
    split: calibrationSplit(tasks),
    splitName: 'dev',
    configuration: options.configuration,
    repeats: 1,
    executor: options.executor,
    executorLabel: options.executorLabel,
    ...(options.scorer === undefined ? {} : { scorer: options.scorer }),
    // No freeze marker and no owner confirmation are involved: the calibration task is in no held-out
    // set, so nothing it runs can contaminate one.
    confirmed: false,
    checksums: null,
    now: options.now,
    ...(options.onAttemptStart === undefined ? {} : { onAttemptStart: options.onAttemptStart }),
    ...(options.onAttemptEnd === undefined ? {} : { onAttemptEnd: options.onAttemptEnd }),
  });

  const written = writeReports(options.outDir, result.records, result.report);
  const passed =
    result.records.length > 0 && result.records.every((record) => record.requirementSatisfied);

  return {
    records: result.records,
    report: result.report,
    passed,
    verdict: calibrationVerdict(result.records, passed),
    resultsPath: written.resultsPath,
    summaryPath: written.summaryPath,
  };
}

/** The calibration result as one screen, in the style of the other gates. */
export function renderCalibration(result: CalibrationResult): string {
  return [renderReport(result.report), result.verdict].join('\n');
}
