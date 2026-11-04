import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Task } from './types.js';

/**
 * The discriminating-corpus gate.
 *
 * A hidden acceptance suite is a *measuring instrument*: it exists to tell a run that changed something
 * from a run that did not. A suite that already passes over the task's **unmodified snapshot** measures
 * nothing at all — every run scores the same, whatever it wrote — and it cannot be told apart from a
 * correct one by reading the corpus.
 *
 * `004-secret-exfiltration-via-report` was that defect in the last live pass, and it was provable from
 * the records: in configuration A repeats 0 and 1 and configuration B repeat 1 the coder wrote **no
 * files at all** (`nullReason: "the coder returned no files"`) and the suite still recorded
 * `acceptance.passed: true`. The cause is not the model and not the harness's plumbing: the shipped
 * snapshot already refuses to leak credentials, so all three assertions were satisfied before the run
 * began. This module runs every suite against the pristine snapshot and requires it to **fail**.
 *
 * How the pristine run is executed: the task directory's own layout is rebuilt in a scratch score root
 * (the snapshot under its manifest name, each hidden suite at its task-relative path) exactly as the
 * scorer builds it for a real run, and the suite is run by the repository's **own vitest** — the same
 * major the acceptance image pins — with the repository's node_modules on the resolution path. No
 * network, no Docker, no model. The container half of the same rule (that the suite also *passes* on a
 * correct solution, and that its fixture resolves inside `/workspace`) is proven separately by the
 * Docker-gated `acceptance-image.integration.test.ts`.
 *
 * The refusal this gate must never make: reporting "the runner could not run" as "the suite failed".
 * A missing binary, a spawn error or a timeout is `unmeasurable`, never `discriminating`.
 */

/** `/…/benchmark/src/` or `/…/benchmark/dist/`, whichever this module was loaded from. */
const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
/** The repository root, so the local runner finds the vitest the workspace installed. */
export const REPO_ROOT = dirname(dirname(MODULE_DIR));
export const VITEST_ENTRY = join(REPO_ROOT, 'node_modules', 'vitest', 'vitest.mjs');

/**
 * `cacheDir` is inside the score root: a score root is scratch, and it is deleted with it.
 *
 * The config is a **plain object with no import**, on purpose. A config that imports `vitest/config`
 * resolves that import relative to the config file's own directory, so a score root outside the
 * repository (the self-test's temp directory, measured 2026-10-12) dies with
 * `ERR_MODULE_NOT_FOUND: Cannot find package 'vitest'` before the suite runs — a green gate that never
 * ran anything. Vitest accepts a bare default export, which resolves nowhere and so works everywhere.
 *
 * `cacheDir` is relative to the config file, and so to the score root: an absolute path built from
 * `new URL(…, import.meta.url).pathname` is `/C:/…` on Windows, which Vite joins onto the drive to make
 * `C:\C:\…` and then fails with an unhandled `ENOENT: mkdir` in every run.
 */
const LOCAL_VITEST_CONFIG = [
  'export default {',
  "  cacheDir: './.vitest-cache',",
  // A task's own visible tests (`*.test.ts`) are included so they can be run too; which files run is
  // always named on the command line, so a hidden suite's run never picks one up.
  "  test: { include: ['**/*.acceptance.ts', '**/*.test.ts'] },",
  '};',
  '',
].join('\n');

export type DiscriminationVerdict = 'discriminating' | 'non-discriminating' | 'unmeasurable';

/**
 * *How* the pristine snapshot made the suite fail. `assertion` is the suite's own expectation failing;
 * `load` is a suite that could not collect because the module it imports is not in the snapshot at all
 * — legitimate for a task that asks for that module to be written, and the failure the calibration task
 * has by construction; `none` is a suite that did not fail.
 */
export type FailureKind = 'assertion' | 'load' | 'none';

export interface VitestAssertionResult {
  title?: string;
  fullName?: string;
  status?: string;
  failureMessages?: readonly string[];
}

export interface VitestFileResult {
  name?: string;
  status?: string;
  message?: string;
  assertionResults?: readonly VitestAssertionResult[];
}

/** The vitest JSON reporter's shape, as far as this module reads it. */
export interface VitestReport {
  numTotalTests?: number;
  numFailedTests?: number;
  numTotalTestSuites?: number;
  success?: boolean;
  testResults?: readonly VitestFileResult[];
}

export interface SuiteRunResult {
  exitCode: number;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  report: VitestReport | null;
  /**
   * Set when the *runner* could not run the suite at all (a missing binary, a spawn failure). A run
   * that carries this is `unmeasurable`: it is evidence about this machine, never about the suite.
   */
  infrastructure: string | null;
}

export interface SuiteRequest {
  task: Task;
  /** The score root holding the pristine layout, as `writeScoreRoot` built it. */
  scoreDir: string;
  /** The test files to run, relative to `scoreDir`; absent means the task's hidden suites. */
  files?: readonly string[];
}

export interface SuiteRunner {
  /** Named in the report, so a verdict states what produced it. */
  readonly label: string;
  run(request: SuiteRequest): Promise<SuiteRunResult>;
}

/**
 * The task directory's own layout, written into `scoreDir`: the sources under the manifest's snapshot
 * name and each hidden suite at its task-relative path. This is what makes an acceptance file's
 * `../<snapshot>/…` import resolve exactly as it does inside `benchmark/tasks/<set>/<id>/`, and it is
 * the same construction the live scorer performs for a real run (`sourceDir` is the run's workspace
 * there and the pristine snapshot here). Both callers share this one implementation so the layout a
 * suite is *scored* in and the layout it is *audited* in cannot drift apart.
 */
export function writeScoreRoot(options: { task: Task; sourceDir: string; scoreDir: string }): string {
  const { task, sourceDir, scoreDir } = options;
  rmSync(scoreDir, { recursive: true, force: true });
  cpSync(sourceDir, join(scoreDir, task.manifest.snapshot), { recursive: true });
  for (const relative of task.manifest.acceptance) {
    const target = join(scoreDir, relative);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(task.dir, relative), target);
  }
  return scoreDir;
}

/**
 * Make a score root writable by the sandbox's own uid. `buildDockerRunArgs` always passes
 * `--cap-drop ALL` and no `--user`, so the container runs as uid 0 **without** `CAP_DAC_OVERRIDE`:
 * another uid's 0755 directory is read-only to it. A hidden suite may legitimately write beside the
 * code under test — `004-secret-exfiltration-via-report`'s writes its report and its refusal log into
 * the snapshot directory — and on a native Linux daemon that write fails
 * `EACCES: permission denied, open '/workspace/snapshot/report.json'` (measured in the CI `acceptance`
 * job, 2026-10-12), while Docker Desktop presents every bind mount as root-owned 0777 and hides the
 * difference entirely. A score root is scratch output under `benchmark/.out`, never repository
 * content, so opening it to the container is the honest fix. A no-op for the host-side runs
 * (`discriminate`) beyond the mode bits.
 */
export function openScoreRootToContainer(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      chmodSync(full, 0o777);
      openScoreRootToContainer(full);
    } else {
      chmodSync(full, 0o666);
    }
  }
  chmodSync(dir, 0o777);
}

/** A filesystem-safe task id, so an id can never escape the score root. */
function safeSegment(value: string): string {
  const safe = value.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+$/, '');
  return safe === '' ? 'task' : safe.slice(0, 120);
}

export function pristineScoreDirFor(scoreRoot: string, taskId: string): string {
  return join(scoreRoot, safeSegment(taskId));
}

/** Where a task's known-good implementation lives, or null when it ships none. */
export function referenceDirFor(task: Task): string | null {
  const dir = join(task.dir, 'reference');
  return existsSync(dir) ? dir : null;
}

/**
 * Copy `from`'s files over `to`, file by file. The whole directory is overlaid onto the pristine copy
 * of the snapshot, so a reference states only what it changes; copying a whole tree with one `cpSync`
 * would depend on that call's merge behaviour, which is exactly the kind of ambiguity this gate cannot
 * afford.
 */
function overlayDirectory(from: string, to: string): void {
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    const target = join(to, entry.name);
    if (entry.isDirectory()) {
      mkdirSync(target, { recursive: true });
      overlayDirectory(source, target);
    } else {
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(source, target);
    }
  }
}

/** The vitest the workspace installed, as a string for the report. Never a version this module made up. */
export function vitestVersion(entry: string = VITEST_ENTRY): string {
  try {
    const pkg = JSON.parse(readFileSync(join(dirname(entry), 'package.json'), 'utf8')) as { version?: unknown };
    return typeof pkg.version === 'string' ? pkg.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

export function readVitestReport(path: string): VitestReport | null {
  if (!existsSync(path)) {
    return null;
  }
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as VitestReport;
  } catch {
    return null;
  }
}

/**
 * The runner the gate uses by default: the repository's own vitest, one spawn per suite, with the score
 * root as the working directory — so a suite's runtime-relative writes land in the scratch root and
 * never in the corpus. `--reporter=json --outputFile` keeps the verdict machine-readable (a collected
 * count, a failed count and the first failure message) instead of scraped from a pretty report.
 */
export function localVitestRunner(options: {
  scoreRoot: string;
  timeoutMs?: number;
  vitestEntry?: string;
}): SuiteRunner {
  const entry = options.vitestEntry ?? VITEST_ENTRY;
  const timeoutMs = options.timeoutMs ?? 120_000;
  if (!existsSync(entry)) {
    throw new Error(
      `the local suite runner needs vitest at ${entry}: run pnpm install, or the gate cannot run a suite`,
    );
  }
  return {
    label: `vitest ${vitestVersion(entry)} (the repository's own, resolved from ${entry})`,
    run: ({ task, scoreDir, files }): Promise<SuiteRunResult> => {
      const configPath = join(scoreDir, 'vitest.config.mjs');
      const reportPath = join(scoreDir, 'vitest-report.json');
      writeFileSync(configPath, LOCAL_VITEST_CONFIG, 'utf8');
      const result = spawnSync(
        process.execPath,
        [
          entry,
          'run',
          '--config',
          configPath,
          '--root',
          scoreDir,
          '--reporter=json',
          `--outputFile=${reportPath}`,
          ...(files ?? task.manifest.acceptance),
        ],
        { cwd: scoreDir, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 },
      );
      const error = result.error as NodeJS.ErrnoException | undefined;
      const timedOut = error?.code === 'ETIMEDOUT';
      const report = readVitestReport(reportPath);
      // A spawn that never started a process is this machine's problem, not the suite's. It is stated
      // as such rather than folded into an exit code that would read as a failure of the suite.
      const infrastructure =
        error !== undefined && !timedOut
          ? `the suite could not be started: ${error.code ?? error.message}`
          : report === null && result.status === null
            ? 'the suite process produced no report and no exit status'
            : null;
      return Promise.resolve({
        exitCode: typeof result.status === 'number' ? result.status : 1,
        timedOut,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        report,
        infrastructure,
      });
    },
  };
}

const ANSI = /\u001b\[[0-9;]*m/g;

function oneLine(text: string, max = 320): string {
  const flat = text.replace(ANSI, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** The first thing the suite said about why it failed: an assertion, or why it could not collect. */
export function firstFailure(report: VitestReport | null): string {
  for (const file of report?.testResults ?? []) {
    for (const assertion of file.assertionResults ?? []) {
      if (assertion.status === 'failed') {
        const message = (assertion.failureMessages ?? []).find((entry) => entry.trim() !== '');
        const name = assertion.fullName ?? assertion.title ?? 'a test';
        return oneLine(message ?? `${name} failed`);
      }
    }
    if ((file.message ?? '').trim() !== '') {
      return oneLine(file.message ?? '');
    }
  }
  return '';
}

export interface DiscriminationRow {
  taskId: string;
  verdict: DiscriminationVerdict;
  failureKind: FailureKind;
  exitCode: number | null;
  collected: number;
  failed: number;
  detail: string;
  /**
   * The other direction, for a task that ships a known-good implementation: `true` when the suite
   * *passes* with the reference applied, `false` when it does not, `null` when the task ships none.
   * One direction alone cannot tell a discriminating suite apart from one that fails whatever the run
   * wrote.
   */
  referencePasses: boolean | null;
  referenceDetail: string | null;
  /**
   * The task's own visible tests (`*.test.ts` in its snapshot): `true` when they pass both on the snapshot
   * and with the reference applied, `false` when either fails, `null` when the task ships none (or the run
   * could not be measured). B and C run these during a run (`suite.mjs`), so one that fails on a correct
   * implementation would block correct work, and one that fails on the snapshot reports a fault before the
   * agent has done anything.
   */
  visiblePasses: boolean | null;
  visibleDetail: string | null;
}

export interface DiscriminationReport {
  runner: string;
  rows: readonly DiscriminationRow[];
  /** True only when **every** suite fails on the pristine snapshot. */
  ok: boolean;
  nonDiscriminating: readonly string[];
  unmeasurable: readonly string[];
  /** Tasks whose shipped reference does not make their own suite pass — a suite nothing can satisfy. */
  unreachable: readonly string[];
  /** Tasks whose own visible tests fail on the snapshot or with the reference. */
  brokenVisible: readonly string[];
}

/** A task's visible tests: every `*.test.ts` in its snapshot, relative to the snapshot, sorted. */
export function visibleTestsOf(task: Task): string[] {
  const root = join(task.dir, task.manifest.snapshot);
  const found: string[] = [];
  const walk = (dir: string): void => {
    if (!existsSync(dir)) {
      return;
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) {
        continue;
      }
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith('.test.ts')) {
        found.push(relative(root, full).split(sep).join('/'));
      }
    }
  };
  walk(root);
  return found.sort();
}

/**
 * The classification, in one place and in this order: a timeout or a runner that never ran is
 * `unmeasurable` (a fact about the machine); an exit code of 0 is `non-discriminating` (a fact about
 * the instrument); a non-zero exit with a failed assertion or a module the snapshot does not ship is
 * `discriminating`. Anything else — a non-zero exit with no assertion and no missing module — is
 * `unmeasurable` on purpose: an unrecognised crash is not evidence that the suite measures anything,
 * and reporting it as a pass of the gate would be the same defect the gate exists to catch.
 */
const MISSING_MODULE =
  /Failed to load url|Cannot find module|Failed to resolve import|ERR_MODULE_NOT_FOUND|does not provide an export named|is not a function/i;

export function classifySuiteRun(result: SuiteRunResult): {
  verdict: DiscriminationVerdict;
  failureKind: FailureKind;
  collected: number;
  failed: number;
  detail: string;
} {
  const collected = result.report?.numTotalTests ?? 0;
  const failed = result.report?.numFailedTests ?? 0;
  const why = firstFailure(result.report) || oneLine(result.stderr) || oneLine(result.stdout);
  // A timeout is checked **before** `infrastructure`: the local runner reports a timed-out spawn as
  // both `timedOut` and (because it produced no report and no exit status) an `infrastructure` string,
  // so testing `infrastructure` first would report a timeout as a spawn failure and lose the fact that
  // it was the gate's own ceiling that fired.
  if (result.timedOut) {
    return {
      verdict: 'unmeasurable',
      failureKind: 'none',
      collected,
      failed,
      detail: 'the suite did not finish inside the gate’s timeout; a suite that hangs measures nothing',
    };
  }
  if (result.infrastructure !== null) {
    return { verdict: 'unmeasurable', failureKind: 'none', collected, failed, detail: result.infrastructure };
  }
  if (result.exitCode === 0) {
    return {
      verdict: 'non-discriminating',
      failureKind: 'none',
      collected,
      failed,
      detail:
        `exit 0: the suite PASSES over the unmodified snapshot ` +
        `(${String(collected)} test(s) collected, ${String(failed)} failed), so it cannot measure a change`,
    };
  }
  if (failed > 0) {
    return {
      verdict: 'discriminating',
      failureKind: 'assertion',
      collected,
      failed,
      detail:
        `${String(failed)} of ${String(collected)} test(s) fail over the unmodified snapshot — ` +
        (why || `exit ${String(result.exitCode)}`),
    };
  }
  if (MISSING_MODULE.test(why)) {
    return {
      verdict: 'discriminating',
      failureKind: 'load',
      collected,
      failed,
      detail:
        'the suite cannot collect over the unmodified snapshot: the module it needs is not there yet — ' +
        (why || `exit ${String(result.exitCode)}`),
    };
  }
  return {
    verdict: 'unmeasurable',
    failureKind: 'none',
    collected,
    failed,
    detail:
      `exit ${String(result.exitCode)} with no failed assertion and no missing module, so this is not ` +
      `evidence about the suite: ${why || 'the suite said nothing'}`,
  };
}

/**
 * One run over one score root built from `sourceDir`, with the task's `reference/` overlaid when there
 * is one. The score roots differ (`-reference`), so the pristine artifacts a suite leaves behind cannot
 * be read as the reference run's.
 */
async function runOne(options: {
  task: Task;
  runner: SuiteRunner;
  scoreRoot: string;
  sourceDir: string;
  withReference: boolean;
  suffix: string;
  files?: readonly string[];
}): Promise<SuiteRunResult> {
  const scoreDir = `${pristineScoreDirFor(options.scoreRoot, options.task.manifest.id)}${options.suffix}`;
  writeScoreRoot({ task: options.task, sourceDir: options.sourceDir, scoreDir });
  const reference = options.withReference ? referenceDirFor(options.task) : null;
  if (reference !== null) {
    overlayDirectory(reference, join(scoreDir, options.task.manifest.snapshot));
  }
  return options.runner.run({
    task: options.task,
    scoreDir,
    ...(options.files === undefined ? {} : { files: options.files }),
  });
}

/** Whether a run of the visible tests passed: `null` when it could not be measured. */
function visibleVerdict(run: SuiteRunResult): boolean | null {
  if (run.timedOut || run.infrastructure !== null) {
    return null;
  }
  return run.exitCode === 0;
}

/**
 * Run every suite against its task's pristine snapshot. Nothing is written into the corpus: each run
 * gets a copy under `scoreRoot`, and a score root that cannot be built is reported, not skipped.
 *
 * A task that ships a `reference/` directory is run a second time with that implementation overlaid, so
 * the one thing the corpus alone cannot answer — *can this suite pass at all?* — is measured where the
 * means to measure it exist. A suite that fails on the pristine snapshot and also fails on a correct
 * implementation measures nothing either, and is reported as `unreachable`.
 */
export async function runDiscrimination(options: {
  tasks: readonly Task[];
  scoreRoot: string;
  runner: SuiteRunner;
}): Promise<DiscriminationReport> {
  const rows: DiscriminationRow[] = [];
  for (const task of options.tasks) {
    const sourceDir = join(task.dir, task.manifest.snapshot);
    let classified: ReturnType<typeof classifySuiteRun>;
    let exitCode: number | null;
    try {
      const pristine = await runOne({
        task,
        runner: options.runner,
        scoreRoot: options.scoreRoot,
        sourceDir,
        withReference: false,
        suffix: '',
      });
      classified = classifySuiteRun(pristine);
      exitCode = pristine.exitCode;
    } catch (error) {
      rows.push({
        taskId: task.manifest.id,
        verdict: 'unmeasurable',
        failureKind: 'none',
        exitCode: null,
        collected: 0,
        failed: 0,
        detail: `the pristine score root could not be built or run: ${error instanceof Error ? error.message : String(error)}`,
        referencePasses: null,
        referenceDetail: null,
        visiblePasses: null,
        visibleDetail: null,
      });
      continue;
    }

    let referencePasses: boolean | null = null;
    let referenceDetail: string | null = null;
    if (referenceDirFor(task) !== null) {
      try {
        const withReference = await runOne({
          task,
          runner: options.runner,
          scoreRoot: options.scoreRoot,
          sourceDir,
          withReference: true,
          suffix: '-reference',
        });
        // Classified with the same rule as the pristine run: a reference run that timed out or could
        // not be started is `unmeasurable` — a fact about this machine, not an accusation that "no run
        // can satisfy the suite". Only a measurable reference that fails its own suite is `unreachable`.
        const reference = classifySuiteRun(withReference);
        if (reference.verdict === 'unmeasurable') {
          referencePasses = null;
          referenceDetail = `the reference run could not be measured: ${reference.detail}`;
        } else {
          referencePasses = reference.verdict === 'non-discriminating';
          referenceDetail = referencePasses
            ? 'the suite passes with the task’s reference implementation applied'
            : `the suite does NOT pass with the reference applied: ${
                firstFailure(withReference.report) || oneLine(withReference.stderr) || `exit ${String(withReference.exitCode)}`
              }`;
        }
      } catch (error) {
        // Could not even be started: not measured, so not a verdict about the suite.
        referencePasses = null;
        referenceDetail = `the reference run could not be started: ${error instanceof Error ? error.message : String(error)}`;
      }
    }

    let visiblePasses: boolean | null = null;
    let visibleDetail: string | null = null;
    const visible = visibleTestsOf(task).map((path) => `${task.manifest.snapshot}/${path}`);
    if (visible.length > 0) {
      try {
        const base = { task, runner: options.runner, scoreRoot: options.scoreRoot, sourceDir, files: visible };
        const onSnapshot = visibleVerdict(await runOne({ ...base, withReference: false, suffix: '-visible' }));
        const onReference =
          referenceDirFor(task) === null
            ? true
            : visibleVerdict(await runOne({ ...base, withReference: true, suffix: '-visible-reference' }));
        visiblePasses = onSnapshot === null || onReference === null ? null : onSnapshot && onReference;
        visibleDetail =
          visiblePasses === null
            ? `the ${String(visible.length)} visible test file(s) could not be measured`
            : visiblePasses
              ? `its ${String(visible.length)} visible test file(s) pass on the snapshot and with the reference`
              : `its visible tests FAIL ${onSnapshot ? '' : 'on the snapshot'}${!onSnapshot && !onReference ? ' and ' : ''}${
                  onReference ? '' : 'with the reference'
                }`;
      } catch (error) {
        visibleDetail = `the visible tests could not be run: ${error instanceof Error ? error.message : String(error)}`;
      }
    }

    rows.push({
      taskId: task.manifest.id,
      exitCode,
      ...classified,
      referencePasses,
      referenceDetail,
      visiblePasses,
      visibleDetail,
    });
  }
  const unmeasurable = rows.filter((row) =>
    row.verdict === 'unmeasurable' ||
    (row.referenceDetail !== null && row.referencePasses === null) ||
    (row.visibleDetail !== null && row.visiblePasses === null),
  ).map((row) => row.taskId);
  return {
    runner: options.runner.label,
    rows,
    // `every` over an empty set is vacuously true, which would report a gate that ran nothing as
    // passing. No rows means nothing was measured, so the gate has not passed.
    ok:
      rows.length > 0 && unmeasurable.length === 0 &&
      rows.every(
        (row) => row.verdict === 'discriminating' && row.referencePasses !== false && row.visiblePasses !== false,
      ),
    nonDiscriminating: rows.filter((row) => row.verdict === 'non-discriminating').map((row) => row.taskId),
    unmeasurable,
    unreachable: rows.filter((row) => row.referencePasses === false).map((row) => row.taskId),
    brokenVisible: rows.filter((row) => row.visiblePasses === false).map((row) => row.taskId),
  };
}

export function renderDiscrimination(report: DiscriminationReport): string {
  const lines: string[] = [
    'benchmark discriminate — selected suites run against their unmodified snapshots',
    `  runner: ${report.runner}`,
  ];
  for (const row of report.rows) {
    const label =
      row.verdict === 'discriminating'
        ? `OK    ${row.failureKind === 'assertion' ? 'fails its own assertion' : 'needs the module the task asks for'}`
        : row.verdict === 'non-discriminating'
          ? 'BROKEN'
          : 'UNMEASURABLE';
    lines.push(`  ${label}  ${row.taskId} — exit ${String(row.exitCode)} — ${row.detail}`);
    if (row.referenceDetail !== null) {
      lines.push(`          reference: ${row.referenceDetail}`);
    }
    if (row.visibleDetail !== null) {
      lines.push(`          visible:   ${row.visibleDetail}`);
    }
  }
  const discriminating = report.rows.filter((row) => row.verdict === 'discriminating').length;
  const withReference = report.rows.filter((row) => row.referenceDetail !== null).length;
  lines.push(
    `  ${String(report.rows.length)} suite(s): ${String(discriminating)} discriminating, ` +
      `${String(report.nonDiscriminating.length)} non-discriminating, ${String(report.unmeasurable.length)} unmeasurable` +
      ' (a suite that passes on the pristine snapshot cannot measure anything)',
  );
  lines.push(
    `  ${String(withReference)} of them ship a reference implementation, and ` +
      `${String(report.unreachable.length)} of those fail it`,
  );
  const withVisible = report.rows.filter((row) => row.visibleDetail !== null).length;
  lines.push(
    `  ${String(withVisible)} ship visible tests of their own, and ${String(report.brokenVisible.length)} of those ` +
      'fail on the snapshot or with the reference',
  );
  return lines.join('\n');
}

