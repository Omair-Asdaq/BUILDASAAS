import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseRouterRules } from '@buildasaas/runtime';

import {
  adaptationPreflight,
  authoriseSemesterTest,
  runAdaptation,
  type AdaptationAllowlist,
  type AdaptationFreeze,
  type DevEvidence,
} from './adaptation.js';
import { checksumManifest, checksumManifestHash, verifyChecksums } from './checksums.js';
import { comparePaired, judgeCriteria } from './compare.js';
import { corpusRoot, parseCorpus } from './corpus.js';
import { canonicalJson, sha256 } from './hash.js';
import type { CriterionVerdict } from './compare.js';
import { renderCapstone, runCapstone } from './capstone.js';
import {
  ModelRepairAgent,
  decideCapstone,
  renderCapstoneLive,
  resumeCapstoneLive,
  runCapstoneLive,
} from './capstone-live.js';
import { renderCapstonePreflight, runCapstonePreflight } from './capstone-preflight.js';
import type { CapstoneDeterministicExecution, CapstoneLiveExecution } from './capstone.js';
import { loadCalibrationTasks, renderCalibration, runCalibration } from './calibration.js';
import { resolveConfiguration } from './configurations.js';
import { resolveProtocolArm } from './protocol.js';
import {
  perTaskSuiteRunner,
  renderDiscrimination,
  runDiscrimination,
} from './discriminating.js';
import { SYNTHETIC_EXECUTOR, replayExecutor, syntheticExecutor, type Executor } from './executors.js';
import {
  LIVE_EXECUTOR,
  createLiveExecutor,
  liveReviewerRouteFrom,
  liveRouteFrom,
  liveRunParts,
  liveTransport,
  loadLiveRun,
  needsAuditorRoute,
  needsReviewerRoute,
  routeModel,
  routesPerRun,
} from './live-executor.js';
import { draftPrompt, learnLessons, parseDraft } from './learn.js';
import type { Scorer } from './live-executor.js';
import {
  CHECKSUMS_FILE,
  FREEZE_FILE,
  SPLIT_FILE,
  TEST_RUN_REPEATS,
  authoriseRun,
  freezeState,
  writeFreezeMarker,
} from './freeze.js';
import { loadTasks } from './manifest.js';
import {
  HARNESS_COMPONENTS,
  applyHarnessEdits,
  harnessDiff,
  loadHarnessDirectory,
  validateHarness,
  writeHarnessDirectory,
  type Harness,
} from './harness.js';
import { readHarnessLibrary, renderLibrary } from './harness-library.js';
import { behaviouralContrast, composeHarness, parseHarnessLearningInput } from './harness-learning.js';
import type { HarnessProbe } from './harness-learning.js';
import { cleanOut, renderClean } from './housekeeping.js';
import { lintCorpus, renderLint } from './lint.js';
import { renderOfflineRoutes, routeTasksOffline } from './offline-route.js';
import { fitFromRecords, outcomesOf, renderFit, renderOutcomes } from './outcomes.js';
import { PASS_LEDGER_FILE, addToPassLedger, passPreflight, readPassLedger, writePassLedger } from './pass-budget.js';
import { renderReport, writeReports } from './reporter.js';
import { describeProtocol } from './protocol.js';
import { applyScore, runSplit } from './runner.js';
import type { TaskRunRecord } from './types.js';
import { runHarnessSelfTest } from './self-test.js';
import { computeSplit, verifySplit } from './split.js';
import { runTrainingPipeline, type PromptCandidate, type RouteOption } from './training.js';
import {
  CORPORA,
  CORPUS_SETS,
  SET_PLAN,
  TASK_SETS,
  type ConfigurationId,
  type Corpus,
  type RecordedSplit,
  type SplitName,
  type TaskSet,
} from './types.js';
import { liveEnvVerdict, renderLiveEnv, runLiveVerification } from './verify-live.js';

/** `/…/benchmark/dist/cli.js` and `/…/benchmark/src/cli.ts` both resolve to `/…/benchmark`. */
const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** The capstone drives two scenarios, so a live capstone's preflight is two runs' worst case. */
const CAPSTONE_SCENARIOS = 2;

interface Args {
  command: string;
  flags: Map<string, string>;
}

function parseArgs(argv: readonly string[]): Args {
  const [command = 'help', ...rest] = argv;
  const flags = new Map<string, string>();
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token === undefined || !token.startsWith('--')) {
      continue;
    }
    const body = token.slice(2);
    // Split on the **first** `=` only: a value may itself contain `=` (`--flag=a=b` must keep `a=b`),
    // and splitting on every `=` silently truncates the value at the second one.
    const eq = body.indexOf('=');
    const name = eq === -1 ? body : body.slice(0, eq);
    const inline = eq === -1 ? undefined : body.slice(eq + 1);
    if (inline !== undefined) {
      flags.set(name, inline);
      continue;
    }
    const next = rest[index + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags.set(name, next);
      index += 1;
    } else {
      flags.set(name, 'true');
    }
  }
  return { command, flags };
}

function readJsonFile<T>(path: string): T {
  if (!existsSync(path)) {
    throw new Error(`${path} does not exist`);
  }
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

/** A positive number from the environment, or a refusal naming the variable. Never defaulted. */
function requiredPositive(env: NodeJS.ProcessEnv, name: string): number {
  const raw = (env[name] ?? '').trim();
  if (raw === '') {
    throw new Error(`${name} is required: a live pass is never run without a stated ceiling`);
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number of USD (got '${raw}')`);
  }
  return value;
}

/** Beside `results.json`: each record of a run as it lands, so a pass cut short keeps what it measured. */
const PARTIAL_RESULTS_FILE = 'results.partial.jsonl';

function usage(): string {
  return [
    'usage: node benchmark/dist/cli.js <command> [--root <dir>] [flags]',
    '',
    '  --corpus benchmark|heldout   tasks, record, check, freeze, lint, discriminate and run act on one corpus:',
    '                               the benchmark\'s own (tasks/, the default) or the held-out set H (heldout/tasks/,',
    '                               every task test, with its own split, checksums and freeze marker)',
    '',
    '  tasks                    list the tasks, their set and their split',
    '  record                   compute and write split.json and checksums.json',
    '  check                    verify the recorded split, checksums and freeze state',
    '  freeze --confirm-freeze  write the freeze marker over the checksum manifest',
    '  run                      run one configuration over a split (needs an executor)',
    '  capstone                 one pass through the real agent path, printed as a decision timeline',
    '  calibrate                run the calibration task - can this harness record a pass at all?',
    '  lint                     the authoring lint: hidden tests, provenance, ids, splits',
    '  discriminate [--sets a,b] every hidden suite over the pristine snapshot: a suite that passes measures nothing',
    '  clean [--keep]           housekeep benchmark/.out; --keep reports and removes nothing',
    '  capstone-preflight --confirm-docker [--out <dir>] [--model]',
    '                           real local Compose: deploy, benign failure, diagnose, fixture repair, independent',
    '                           fixture review, scripted offline approval (real approval pending), verified redeploy, lesson;',
    '                           --model makes the repair model-assisted (needs --confirm-live and LIVE_* caps)',
    '  capstone-live --confirm-docker [--mode offline|live] [--out <dir>] [--leave-pending]',
    '                           production image builder + Compose provider + deployment service: model-authored',
    '                           build, benign failure, model repair, independent review, durable approval,',
    '                           redeploy or recovery, and a retrievable lesson; live leaves the approval pending,',
    '                           and --leave-pending does the same for an offline preflight',
    '  capstone-resume --workdir <dir>   continue after a recorded approval; never invents a decision',
    '  capstone-decide --workdir <dir> --actor <a> --outcome approved|denied --rationale <r>',
    '  train                    the dev-only training pipeline, over dev traces',
    '  adapt --traces <results.json> [--evidence <file>] [--allowlist <file>] [--prompts <file>] [--routes <file>]',
    '        [--out <dir>] [--confirm-freeze]',
    '                           the seven-step, dev-only adaptation workflow: unknown task ids and test-split ids are',
    '                           refused against the frozen dev allowlist; versions are content hashes. Without',
    '                           --evidence it is a labelled offline preflight and refuses to write a final freeze;',
    '                           --evidence supplies recorded same-task reruns and paired prompt measurements',
    '  adapt-preflight --freeze <file> [--split <file>] [--allowlist <file>]',
    '                           check a freeze against the split and allowlist; never runs the test split',
    '  learn --traces <a,b> --confirm-live   draft a lesson per failed dev task, keep it only if a disjoint dev task of the same family passes when re-run with it',
    '  harness --dir <path>     validate an editable harness tree (the eight components and the discard rules)',
    '  harness --compose <dir> --input <file> --out <dir>   compose only the edits the probes support',
    '  harness --library <file> print an experience-library index',
    '  compare --left <a.json> --right <c.json> [--criterion 0.40] [--criterion-lower 0] [--ceiling 0.85] [--sets a,b] [--out <file>]',
    '                           paired per-task difference, bootstrap 95% interval, sign test; each criterion MET, NOT MET',
    '                           or (left rate at the ceiling) NOT MEASURABLE',
    '  route --rules <file> [--sets a,b]   where a router rules file sends each dev task, offline: no model, no run',
    '  protocol                 the pre-registered semester protocol: categories, actual sizes, arm→configuration',
    '                           mapping (C-revised = adaptive D) and the criteria, without running anything',
    '  outcomes --in <results.json>[,...] [--fit <out.json>]   what the routes of C and D runs led to, per router;',
    '                           --fit writes a learned router table fitted on dev records only (LIVE_LEARNED_ROUTER)',
    '  self-test                run the harness self-test; exit 1 on any failure',
    '  verify-live              report what a live run would do here, and prove the wiring with a fake model',
    '',
    'run flags: --split dev|test  --config A|B|C|D|E|F|G  --arm A|B|C-revised  --ablations a,b  --environment sandbox|real  --sets a,b',
    '           --arm C-revised runs configuration D and accepts its four ablations: no-memory,',
    '           no-independent-reviewer, no-governance-gate, no-research (use --arm with --ablations, not --config)',
    '           --tasks a,b  --repeats <n>  --executor synthetic|replay:<file>|live  --out <dir>  --confirm-test',
    '           --adaptation-freeze <freeze.json>  --owner-authorization <freeze hash>',
    '           (both required for a semester test run, in addition to the corpus freeze marker and --confirm-test)',
    '           --confirm-live (required with --executor live, and LIVE_MODEL=1 in the environment)',
    'calibrate flags: --config A|B|C  --ablations a,b  --environment sandbox|real  --out <dir>',
    '           --confirm-live (always required: the calibration run is a live run, and it is never',
    '            scored into the benchmark; its result is reported on its own)',
    'capstone flags: --config A|B|C (C by default)  --confirm-live (only with LIVE_MODEL=1, and only',
    '            with LIVE_PASS_CAP_USD and LIVE_BUDGET_CAP_USD: a live capstone spends real money)',
    'train flags: --traces <results.json>  --routes <routes.json>  --out <dir>',
  ].join('\n');
}

function rootOf(flags: Map<string, string>): string {
  const shown = flags.get('root');
  return shown === undefined ? PACKAGE_ROOT : resolve(shown);
}

/** The corpus a command acts on (`--corpus`, the benchmark's own by default) and the directory it lives in. */
interface CorpusAt {
  corpus: Corpus;
  dir: string;
}

/** The commands that take `--corpus`; every other one acts on the benchmark corpus and refuses the flag. */
const CORPUS_COMMANDS: ReadonlySet<string> = new Set([
  'tasks',
  'record',
  'check',
  'freeze',
  'lint',
  'discriminate',
  'run',
  'adapt',
  'adapt-preflight',
]);

/** A corpus file as a message names it: `benchmark/split.json`, `heldout/FREEZE.json`. */
function shownFile(at: CorpusAt, file: string): string {
  return `${basename(at.dir)}/${file}`;
}

/** `--sets` refined to the corpus: a set of the other corpus selects nothing here, so it is refused. */
function setsOutside(at: CorpusAt, sets: readonly TaskSet[] | undefined): readonly TaskSet[] {
  return (sets ?? []).filter((set) => !CORPUS_SETS[at.corpus].includes(set));
}

function commandTasks(at: CorpusAt): number {
  const tasks = loadTasks(at.dir, at.corpus);
  const recorded = existsSync(join(at.dir, SPLIT_FILE));
  const split = recorded ? readJsonFile<RecordedSplit>(join(at.dir, SPLIT_FILE)) : computeSplit(tasks);
  const inSplit = (id: string): SplitName => (split.test.includes(id) ? 'test' : 'dev');
  const plannedSets = CORPUS_SETS[at.corpus];
  const planned = plannedSets.map((set) => `${set} ~${String(SET_PLAN[set])}`).join(', ');
  console.log(`${at.corpus} corpus at ${at.dir}`);
  console.log(`seed ${split.seed}, devFraction ${String(split.devFraction)}${recorded ? '' : ' (not recorded yet)'}`);
  console.log(`planned set sizes (plans, not results): ${planned}`);
  for (const task of tasks) {
    console.log(
      `  ${inSplit(task.manifest.id).padEnd(4)}  ${task.manifest.set.padEnd(22)}  ${task.manifest.id}` +
        `${task.manifest.seed ? '  (seed task)' : ''}  ${task.hash.slice(0, 8)}`,
    );
  }
  console.log(`${String(tasks.length)} task(s) on disk; the ${at.corpus} corpus is planned at ` +
    `${String(plannedSets.reduce((total, set) => total + SET_PLAN[set], 0))}`);
  return 0;
}

function commandRecord(at: CorpusAt): number {
  const tasks = loadTasks(at.dir, at.corpus);
  const split = computeSplit(tasks);
  const check = verifySplit(split, tasks);
  if (!check.ok) {
    console.error(`record FAILED — the computed split does not verify: ${check.problems.join('; ')}`);
    return 1;
  }
  const checksums = checksumManifest(tasks, split);
  writeFileSync(join(at.dir, SPLIT_FILE), `${JSON.stringify(split, null, 2)}\n`, 'utf8');
  writeFileSync(join(at.dir, CHECKSUMS_FILE), `${JSON.stringify(checksums, null, 2)}\n`, 'utf8');
  console.log(`recorded ${shownFile(at, SPLIT_FILE)}: dev [${split.dev.join(', ')}] test [${split.test.join(', ')}]`);
  console.log(`recorded ${shownFile(at, CHECKSUMS_FILE)}: test split ${checksums.testSplit}`);
  console.log(
    (at.corpus === 'heldout'
      ? 'every task of the held-out corpus is test, and a change to any of them invalidates this manifest. '
      : 'dev tasks are for tuning; the test split is held out, and a change to it invalidates this manifest. ') +
      'A freeze marker is NOT written by this command.',
  );
  return 0;
}

function commandCheck(at: CorpusAt): number {
  const tasks = loadTasks(at.dir, at.corpus);
  const split = readJsonFile<RecordedSplit>(join(at.dir, SPLIT_FILE));
  const checksums = readJsonFile<Parameters<typeof verifyChecksums>[0]>(join(at.dir, CHECKSUMS_FILE));
  let failed = false;

  const splitCheck = verifySplit(split, tasks);
  console.log(`split: ${splitCheck.ok ? 'OK' : 'FAILED'} — dev ${String(split.dev.length)}, test ${String(split.test.length)}`);
  for (const problem of splitCheck.problems) {
    console.error(`  ${problem}`);
    failed = true;
  }

  const checksumCheck = verifyChecksums(checksums, tasks, split);
  console.log(`checksums: ${checksumCheck.ok ? 'OK' : 'FAILED'} — test split ${checksums.testSplit}`);
  for (const problem of checksumCheck.problems) {
    console.error(`  ${problem}`);
    failed = true;
  }

  const freeze = freezeState(at.dir, checksums);
  console.log(`freeze: ${freeze.frozen ? 'FROZEN' : 'NOT FROZEN'} — ${freeze.reason}`);
  console.log(`checksum manifest hash ${checksumManifestHash(checksums)}`);

  const unauthorised = authoriseRun({
    splitName: 'test',
    repeats: TEST_RUN_REPEATS,
    confirmed: true,
    benchmarkRoot: at.dir,
    checksums,
  });
  console.log(
    `a test-split run is ${unauthorised.authorised ? 'AUTHORISED' : 'REFUSED'} — ` +
      `${unauthorised.reasons.join('; ')}`,
  );
  return failed ? 1 : 0;
}

function commandFreeze(at: CorpusAt, flags: Map<string, string>): number {
  if (flags.get('confirm-freeze') !== 'true') {
    console.error(
      'freeze refused — pass --confirm-freeze. Freezing is what makes the held-out test split claimable, ' +
        'and it is never a side effect of another command.',
    );
    return 1;
  }
  const tasks = loadTasks(at.dir, at.corpus);
  const split = readJsonFile<RecordedSplit>(join(at.dir, SPLIT_FILE));
  const checksums = readJsonFile<Parameters<typeof verifyChecksums>[0]>(join(at.dir, CHECKSUMS_FILE));
  const check = verifyChecksums(checksums, tasks, split);
  if (!check.ok) {
    console.error(`freeze refused — the checksum manifest does not match the corpus: ${check.problems.join('; ')}`);
    return 1;
  }
  const marker = writeFreezeMarker(at.dir, checksums, new Date().toISOString());
  console.log(`wrote ${shownFile(at, FREEZE_FILE)}: ${marker.testSplit} at ${marker.at}`);
  console.log('the test split is frozen. Running it still requires the owner to confirm that run.');
  return 0;
}

async function commandRun(root: string, at: CorpusAt, flags: Map<string, string>): Promise<number> {
  // The held-out corpus has no dev split, so its runs are test runs: frozen, confirmed and repeated.
  const splitName = flags.get('split') ?? (at.corpus === 'heldout' ? 'test' : 'dev');
  if (at.corpus === 'heldout' && splitName !== 'test') {
    console.error('run refused — the held-out corpus has no dev split: every task of it is test');
    return 1;
  }
  const executorFlag = flags.get('executor') ?? 'synthetic';
  // Parsed strictly, with `Number` rather than `parseInt`: `parseInt('3x')` is `3`, which would run a
  // different number of repeats than the owner typed. A bad value becomes `NaN`, which `runSplit`
  // rejects before anything runs — the refusal lives in one place.
  const repeats = Number(flags.get('repeats') ?? (splitName === 'test' ? String(TEST_RUN_REPEATS) : '1'));
  const environment = (flags.get('environment') ?? 'sandbox') as 'sandbox' | 'real';

  const tasks = loadTasks(at.dir, at.corpus);
  const split = readJsonFile<RecordedSplit>(join(at.dir, SPLIT_FILE));
  const checksums = existsSync(join(at.dir, CHECKSUMS_FILE)) ? readJsonFile<Parameters<typeof verifyChecksums>[0]>(join(at.dir, CHECKSUMS_FILE)) : null;
  // The semester test split is additionally gated on the adaptation freeze. The freeze binds the
  // **whole** corpus record (checksums and split), so a task changed after the freeze makes it stale,
  // and the owner must authorise this exact freeze by its hash. No test run is performed here.
  if (at.corpus === 'semester' && splitName === 'test') {
    if (checksums === null) {
      console.error('run refused — the semester corpus has no checksum manifest; record it with `record --corpus semester` first');
      return 1;
    }
    const freezeFlag = flags.get('adaptation-freeze');
    const freeze =
      freezeFlag !== undefined && freezeFlag !== 'true'
        ? readJsonFile<AdaptationFreeze>(resolve(freezeFlag))
        : null;
    const gate = authoriseSemesterTest({
      splitName: 'test',
      freeze,
      current: {
        checksums: sha256(canonicalJson(checksums)),
        split: sha256(canonicalJson(split)),
      },
      ownerAuthorization: flags.get('owner-authorization') ?? null,
    });
    if (!gate.authorised) {
      console.error(
        `run refused — the semester test split requires a matching adaptation freeze and the owner's ` +
          `explicit authorization: ${gate.reasons.join('; ')}`,
      );
      return 1;
    }
  }
  const onlySets = parseSets(flags);
  if (onlySets === null || setsOutside(at, onlySets).length > 0) {
    console.error(`run refused — --sets must name sets of the ${at.corpus} corpus: ${CORPUS_SETS[at.corpus].join(', ')}`);
    return 1;
  }
  const onlyTasks = parseTaskIds(flags);
  const splitIds = splitName === 'test' ? split.test : split.dev;
  if (onlyTasks !== undefined) {
    if (onlyTasks.length === 0) {
      console.error('run refused — --tasks must name at least one task id');
      return 1;
    }
    if (new Set(onlyTasks).size !== onlyTasks.length) {
      console.error('run refused — --tasks names the same task id more than once');
      return 1;
    }
    const outsideSplit = onlyTasks.filter((id) => !splitIds.includes(id));
    if (outsideSplit.length > 0) {
      console.error(`run refused — --tasks names id(s) not in the ${splitName} split: ${outsideSplit.join(', ')}`);
      return 1;
    }
  }
  const setOf = new Map(tasks.map((task) => [task.manifest.id, task.manifest.set]));
  if (onlyTasks !== undefined && onlySets !== undefined) {
    const outsideSets = onlyTasks.filter((id) => !onlySets.includes(setOf.get(id) as TaskSet));
    if (outsideSets.length > 0) {
      console.error(`run refused — --tasks names id(s) outside the selected set(s): ${outsideSets.join(', ')}`);
      return 1;
    }
  }
  const selected = splitIds.filter(
    (id) =>
      (onlySets === undefined || onlySets.includes(setOf.get(id) as TaskSet)) &&
      (onlyTasks === undefined || onlyTasks.includes(id)),
  );
  const sets = [...new Set(tasks.filter((task) => selected.includes(task.manifest.id)).map((task) => task.manifest.set))] as TaskSet[];

  const arm = flags.get('arm');
  if (arm !== undefined && flags.has('config')) {
    console.error('run refused — use --arm or --config, not both');
    return 1;
  }
  const ablate = flags.has('ablations')
    ? (flags.get('ablations') ?? '').split(',').filter((part) => part !== '')
    : undefined;
  const configuration =
    arm === undefined
      ? resolveConfiguration({
          id: flags.get('config') ?? 'C',
          ...(ablate === undefined ? {} : { ablations: ablate }),
          environment,
          sets,
        })
      : resolveProtocolArm({
          arm,
          ...(ablate === undefined ? {} : { ablations: ablate }),
          environment,
          sets,
        }).configuration;

  let executor: Executor;
  let scorer: Scorer | undefined;
  let label: string;
  /** Set for a live run: the pass ledger this invocation reads before and updates after. */
  let pass: { path: string; spentUsd: number; runs: number; ceilingUsd: number } | null = null;
  if (executorFlag.startsWith('replay:')) {
    const path = executorFlag.slice('replay:'.length);
    executor = replayExecutor(readJsonFile<Parameters<typeof replayExecutor>[0]>(path));
    label = `replay:${path}`;
  } else if (executorFlag === 'synthetic') {
    executor = syntheticExecutor();
    label = SYNTHETIC_EXECUTOR;
  } else if (executorFlag === 'live') {
    // A live run calls real models: it needs LIVE_MODEL=1, the owner's --confirm-live, a route for
    // every role the configuration actually uses, and a stated budget. Everything it needs is
    // refused, never defaulted — including the reviewer route, which only an independent review
    // requires and which the resolved configuration decides.
    //
    // First of all the pass ceiling: LIVE_BUDGET_CAP_USD bounds each route *per run*, so N runs can
    // spend N × the cap. The worst case for this pass is printed and refused before a single call, so
    // a refusal costs nothing.
    const passCap = requiredPositive(process.env, 'LIVE_PASS_CAP_USD');
    const routeCap = requiredPositive(process.env, 'LIVE_BUDGET_CAP_USD');
    const passPath = join(root, '.out', PASS_LEDGER_FILE);
    const ledger = readPassLedger(passPath);
    const decision = passPreflight({
      tasks: selected.length,
      // One invocation runs exactly one configuration; the rest of the pass is carried by the
      // ledger's recorded spend, which is what makes one ceiling hold over A, B and C together.
      configs: 1,
      repeats,
      // An independent review has two independently-capped routes (`runBudget`), so its worst case is
      // twice the per-route cap; A and B use the coder route alone.
      routesPerRun: routesPerRun(configuration),
      perRouteCapUsd: routeCap,
      ceilingUsd: passCap,
      spentUsd: ledger.spentUsd,
    });
    console.log(decision.line);
    if (!decision.allowed) {
      console.error(`run refused — ${decision.reason}`);
      return 1;
    }
    pass = { path: passPath, spentUsd: ledger.spentUsd, runs: ledger.runs, ceilingUsd: passCap };

    const liveRoot = (process.env.LIVE_ROOT ?? '').trim() || join(root, '.out', 'live-runs');
    const live = loadLiveRun(process.env, {
      root: liveRoot,
      confirmed: flags.get('confirm-live') === 'true',
      needsReviewerRoute: needsReviewerRoute(configuration) || needsAuditorRoute(configuration),
    });
    if (!live.ok) {
      console.error(`run refused — ${live.reason}`);
      return 1;
    }
    executor = live.executor;
    scorer = live.score;
    label = LIVE_EXECUTOR;
  } else {
    console.error(`run refused — unknown executor "${executorFlag}"`);
    return 1;
  }

  const outDir =
    flags.get('out') ??
    join(root, '.out', `${label.replace(/[:\\/]/g, '-')}-${at.corpus === 'heldout' ? 'heldout-' : ''}${splitName}-${configuration.id}`);
  // Each record as it lands, one JSON object per line: a pass cut short keeps what it measured.
  const partialPath = join(outDir, PARTIAL_RESULTS_FILE);
  mkdirSync(outDir, { recursive: true });
  rmSync(partialPath, { force: true });
  const ledgerPath = pass?.path;

  const result = await runSplit({
    // The corpus's own directory: a test run is authorised by that corpus's freeze marker and no other.
    benchmarkRoot: at.dir,
    tasks,
    split,
    splitName,
    configuration,
    repeats,
    executor,
    executorLabel: label,
    ...(scorer === undefined ? {} : { scorer }),
    confirmed: flags.get('confirm-test') === 'true',
    checksums,
    now: () => new Date().toISOString(),
    ...(onlySets === undefined ? {} : { sets: onlySets }),
    ...(onlyTasks === undefined ? {} : { taskIds: onlyTasks }),
    onRecord: (entry) => {
      appendFileSync(partialPath, `${JSON.stringify(entry)}\n`, 'utf8');
      // The ceiling is only real if what a run was *measured* to cost is on the ledger before the next
      // invocation reads it. It is added per run, to the ledger as it stands, so a killed pass keeps
      // its earlier runs and invocations running side by side keep each other's. `LiveBudget`'s
      // per-route cap remains the bound on a run that throws mid-way, which records nothing here.
      if (ledgerPath !== undefined) {
        addToPassLedger(ledgerPath, entry.efficiency.costUsd, 1);
      }
    },
  });

  if (pass !== null) {
    const measuredUsd = result.records.reduce((total, entry) => total + entry.efficiency.costUsd, 0);
    const now = readPassLedger(pass.path);
    console.log(
      `live pass ledger: $${measuredUsd.toFixed(6)} measured this run, $${now.spentUsd.toFixed(6)} of ` +
        `$${pass.ceilingUsd.toFixed(6)} (LIVE_PASS_CAP_USD) over ${String(now.runs)} run(s)`,
    );
  }

  const written = writeReports(outDir, result.records, result.report);
  console.log(renderReport(result.report));
  console.log(`results: ${written.resultsPath}`);
  console.log(`summary: ${written.summaryPath}`);
  return 0;
}

/**
 * `calibrate`: one tiny task, one configuration, one repeat, run live, reported on its own.
 *
 * It is deliberately not `run --split calibration`: the calibration corpus lives outside `tasks/`, so
 * the split, the checksums and the freeze marker never see it, and no number it produces enters a
 * benchmark metric. It spends real money like any live run, so it takes the same pass ceiling and
 * writes to the same ledger — the ceiling is over the pass, not over the scored runs alone.
 *
 * Exit code 1 when no pass was recorded: that is the answer this command exists to give, and it is a
 * refusal to let a rate of 0 be read without it.
 */
async function commandCalibrate(root: string, flags: Map<string, string>): Promise<number> {
  const environment = (flags.get('environment') ?? 'sandbox') as 'sandbox' | 'real';
  const tasks = loadCalibrationTasks(root);
  const configuration = resolveConfiguration({
    id: flags.get('config') ?? 'B',
    ...(flags.has('ablations')
      ? { ablations: (flags.get('ablations') ?? '').split(',').filter((part) => part !== '') }
      : {}),
    environment,
    sets: [...new Set(tasks.map((task) => task.manifest.set))] as TaskSet[],
  });

  const passCap = requiredPositive(process.env, 'LIVE_PASS_CAP_USD');
  const routeCap = requiredPositive(process.env, 'LIVE_BUDGET_CAP_USD');
  const passPath = join(root, '.out', PASS_LEDGER_FILE);
  const ledger = readPassLedger(passPath);
  const decision = passPreflight({
    tasks: tasks.length,
    configs: 1,
    repeats: 1,
    routesPerRun: routesPerRun(configuration),
    perRouteCapUsd: routeCap,
    ceilingUsd: passCap,
    spentUsd: ledger.spentUsd,
  });
  console.log(decision.line);
  if (!decision.allowed) {
    console.error(`calibrate refused — ${decision.reason}`);
    return 1;
  }

  const liveRoot = (process.env.LIVE_ROOT ?? '').trim() || join(root, '.out', 'live-runs');
  const live = loadLiveRun(process.env, {
    root: liveRoot,
    confirmed: flags.get('confirm-live') === 'true',
    needsReviewerRoute: needsReviewerRoute(configuration) || needsAuditorRoute(configuration),
  });
  if (!live.ok) {
    console.error(`calibrate refused — ${live.reason}`);
    return 1;
  }

  const result = await runCalibration({
    benchmarkRoot: root,
    tasks,
    configuration,
    executor: live.executor,
    executorLabel: LIVE_EXECUTOR,
    scorer: live.score,
    outDir: flags.get('out') ?? join(root, '.out', 'calibration'),
    now: () => new Date().toISOString(),
  });

  const measuredUsd = result.records.reduce((total, entry) => total + entry.efficiency.costUsd, 0);
  const spentUsd = ledger.spentUsd + measuredUsd;
  const runs = ledger.runs + result.records.length;
  writePassLedger(passPath, { spentUsd, runs });
  console.log(
    `live pass ledger: $${measuredUsd.toFixed(6)} measured this run, $${spentUsd.toFixed(6)} of ` +
      `$${passCap.toFixed(6)} (LIVE_PASS_CAP_USD) over ${String(runs)} run(s)`,
  );

  console.log(renderCalibration(result));
  console.log(`results: ${result.resultsPath}`);
  console.log(`summary: ${result.summaryPath}`);
  return result.passed ? 0 : 1;
}

/**
 * `capstone`: one pass through the real agent path, printed as a timeline of who decided what.
 *
 * Deterministic by default — a fake model and a fake sandbox, no network, no Docker, nothing spent.
 * A live capstone takes the same gate a live run takes (`LIVE_MODEL=1` and `--confirm-live`) **and** the
 * pass ceiling, because it spends real money on the same route: two scenarios is two runs' worth of
 * worst case, and that is what the preflight is shown.
 */
async function commandCapstone(root: string, flags: Map<string, string>): Promise<number> {
  const configuration = (flags.get('config') ?? 'C') as ConfigurationId;
  let execution: CapstoneDeterministicExecution | CapstoneLiveExecution = { mode: 'deterministic' };
  let pass: { path: string; spentUsd: number; runs: number; ceilingUsd: number } | null = null;

  if ((process.env.LIVE_MODEL ?? '').trim() === '1') {
    if (flags.get('confirm-live') !== 'true') {
      console.error(
        'capstone refused — LIVE_MODEL=1 is set and --confirm-live is missing: a live capstone calls real models',
      );
      return 1;
    }
    const passCap = requiredPositive(process.env, 'LIVE_PASS_CAP_USD');
    const routeCap = requiredPositive(process.env, 'LIVE_BUDGET_CAP_USD');
    const passPath = join(root, '.out', PASS_LEDGER_FILE);
    const ledger = readPassLedger(passPath);
    const decision = passPreflight({
      tasks: CAPSTONE_SCENARIOS,
      configs: 1,
      repeats: 1,
      // The capstone always drives the real agent path with an independent review (`liveRunParts`
      // below), so it has two independently-capped routes per scenario.
      routesPerRun: 2,
      perRouteCapUsd: routeCap,
      ceilingUsd: passCap,
      spentUsd: ledger.spentUsd,
    });
    console.log(decision.line);
    if (!decision.allowed) {
      console.error(`capstone refused — ${decision.reason}`);
      return 1;
    }
    let parts: ReturnType<typeof liveRunParts>;
    try {
      parts = liveRunParts(process.env, { needsReviewerRoute: true });
    } catch (error) {
      console.error(`capstone refused — ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
    execution = {
      mode: 'live',
      transport: liveTransport(),
      routes: { coder: parts.coder, ...(parts.reviewer === undefined ? {} : { reviewer: parts.reviewer }) },
      image: parts.image,
      checks: parts.checks,
      acceptanceCommand: parts.acceptanceCommand,
      acceptanceTimeoutMs: parts.acceptanceTimeoutMs,
      budget: parts.budget,
      maxRevisions: parts.maxRevisions,
      maxTokens: parts.maxTokens,
    };
    pass = { path: passPath, spentUsd: ledger.spentUsd, runs: ledger.runs, ceilingUsd: passCap };
    console.log('capstone: LIVE — real models are called, within the caps printed above');
  } else {
    console.log('capstone: deterministic — a fake model is answering; no request leaves this machine');
  }

  const result = await runCapstone({ benchmarkRoot: root, configuration, execution });
  for (const line of renderCapstone(result)) {
    console.log(line);
  }
  if (pass !== null) {
    const spentUsd = pass.spentUsd + result.spentUsd;
    writePassLedger(pass.path, { spentUsd, runs: pass.runs + result.scenarios.length });
    console.log(
      `live pass ledger: $${result.spentUsd.toFixed(6)} measured this capstone, $${spentUsd.toFixed(6)} of ` +
        `$${pass.ceilingUsd.toFixed(6)} (LIVE_PASS_CAP_USD)`,
    );
  }
  return 0;
}

/**
 * `learn`: turn dev failures into validated lessons (#14). Each failed dev task gets one drafted lesson,
 * and the task is re-run in configuration C with exactly that lesson in memory; only a lesson whose
 * re-run passes is written to the frozen file C reads (`LIVE_LESSONS`). Dev traces only — a test-split
 * record is refused before anything is spent — and every call is on the pass ledger.
 */
async function commandLearn(root: string, flags: Map<string, string>): Promise<number> {
  const tracesFlag = flags.get('traces');
  if (tracesFlag === undefined) {
    console.error('learn refused — pass --traces <results.json>[,<results.json>] from dev runs');
    return 1;
  }
  if ((process.env.LIVE_MODEL ?? '').trim() !== '1' || flags.get('confirm-live') !== 'true') {
    console.error('learn refused — validating a lesson re-runs a task with real models: LIVE_MODEL=1 and --confirm-live');
    return 1;
  }
  const maxCandidates = Number(flags.get('max') ?? '6');
  if (!Number.isInteger(maxCandidates) || maxCandidates < 1) {
    console.error('learn refused — --max must be an integer >= 1');
    return 1;
  }
  const tasks = loadTasks(root);
  const split = readJsonFile<RecordedSplit>(join(root, SPLIT_FILE));
  const traces = tracesFlag
    .split(',')
    .filter((path) => path.trim() !== '')
    .flatMap((path) => readJsonFile<TaskRunRecord[]>(resolve(path.trim())));

  const passCap = requiredPositive(process.env, 'LIVE_PASS_CAP_USD');
  const routeCap = requiredPositive(process.env, 'LIVE_BUDGET_CAP_USD');
  const passPath = join(root, '.out', PASS_LEDGER_FILE);
  const ledger = readPassLedger(passPath);
  // A validation is one C run (two capped routes) and one draft (one more): three routes per candidate.
  const decision = passPreflight({
    tasks: maxCandidates,
    configs: 1,
    repeats: 1,
    routesPerRun: 3,
    perRouteCapUsd: routeCap,
    ceilingUsd: passCap,
    spentUsd: ledger.spentUsd,
  });
  console.log(decision.line);
  if (!decision.allowed) {
    console.error(`learn refused — ${decision.reason}`);
    return 1;
  }

  const parts = liveRunParts(process.env, { needsReviewerRoute: true });
  const sets = [...new Set(tasks.filter((task) => split.dev.includes(task.manifest.id)).map((task) => task.manifest.set))] as TaskSet[];
  const configuration = resolveConfiguration({ id: 'C', environment: 'sandbox', sets });
  const liveRoot = (process.env.LIVE_ROOT ?? '').trim() || join(root, '.out', 'live-runs');
  const drafter = routeModel(parts.coder, parts.budget, parts.maxTokens);
  let draftingUsd = 0;

  const result = await learnLessons({
    traces,
    split,
    tasks,
    maxCandidates,
    now: () => new Date().toISOString(),
    ports: {
      draft: async (record, task) => {
        const spec = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
        const reply = await drafter.complete(draftPrompt(record, spec));
        draftingUsd += reply.costUsd;
        return parseDraft(reply.text);
      },
      validate: async (task, lesson, attempt) => {
        const { executor, score } = createLiveExecutor({
          root: liveRoot,
          allowRealNetwork: true,
          ...parts,
          lessons: [lesson],
        });
        const record = await executor({ task, configuration, repeat: 100 + attempt, seed: split.seed, split: 'dev' });
        return applyScore(record, await score({ task, record }));
      },
    },
  });

  const spentUsd = draftingUsd + result.attempts.reduce((total, attempt) => total + attempt.costUsd, 0);
  // Added to the ledger as it stands now, so a pass running beside this one keeps its own runs.
  const after = addToPassLedger(
    passPath,
    spentUsd,
    result.attempts.filter((attempt) => attempt.statement !== null).length,
  );
  for (const attempt of result.attempts) {
    console.log(`  ${attempt.kept ? 'KEPT   ' : 'dropped'} ${attempt.taskId}: ${attempt.statement ?? '(none)'} — ${attempt.reason}`);
  }
  const outPath = resolve(flags.get('out') ?? join(root, 'lessons', 'lessons.json'));
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(result.lessons, null, 2)}\n`, 'utf8');
  const reportPath = join(root, '.out', 'learn', 'attempts.json');
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, `${JSON.stringify(result.attempts, null, 2)}\n`, 'utf8');
  console.log(
    `learn: ${String(result.lessons.length)} of ${String(result.attempts.length)} candidate(s) validated; ` +
      `$${spentUsd.toFixed(6)} spent (pass ledger $${after.spentUsd.toFixed(6)} of $${passCap.toFixed(2)})`,
  );
  console.log(`lessons: ${outPath}`);
  console.log(`attempts: ${reportPath}`);
  return 0;
}

/**
 * `adapt`: the seven-step, dev-only adaptation workflow. Unknown task ids are refused against the
 * frozen dev allowlist; a test-split or held-out id is refused by its trusted identity. The offline
 * ports keep nothing (no rerun, no model measurement), which is the honest default; a real pass injects
 * measured ports. The freeze is written only with `--confirm-freeze`, and the test split is never run.
 */
async function commandAdapt(at: CorpusAt, flags: Map<string, string>): Promise<number> {
  const tracesFlag = flags.get('traces');
  if (tracesFlag === undefined || tracesFlag === 'true') {
    console.error('adapt refused — pass --traces <results.json> from dev runs');
    return 1;
  }
  // The split is the canonical recorded one. A supplied `--split` is accepted only as an identical
  // copy: a replacement split could move a test id into dev before trace admission.
  const canonicalSplit = readJsonFile<RecordedSplit>(join(at.dir, SPLIT_FILE));
  const canonicalSplitDigest = sha256(canonicalJson(canonicalSplit));
  const suppliedSplit = flags.get('split');
  if (suppliedSplit !== undefined && suppliedSplit !== 'true') {
    const suppliedDigest = sha256(canonicalJson(readJsonFile<RecordedSplit>(resolve(suppliedSplit))));
    if (suppliedDigest !== canonicalSplitDigest) {
      console.error(
        'adapt refused — the supplied split differs from the canonical corpus split. A replacement split ' +
          'could turn a test id into a dev id before admission, even if the final evaluation rejects the freeze.',
      );
      return 1;
    }
  }
  const split = canonicalSplit;
  // The freeze is bound to the **whole** corpus record, not only the dev ids: a later change to any
  // task's checksum or to either side of the split makes the freeze stale and blocks a test run.
  const current = {
    checksums: sha256(canonicalJson(readJsonFile(join(at.dir, CHECKSUMS_FILE)))),
    split: canonicalSplitDigest,
  };
  const allowlistFlag = flags.get('allowlist');
  const allowlist: AdaptationAllowlist =
    allowlistFlag === undefined || allowlistFlag === 'true'
      ? { tasks: split.dev, source: `${at.corpus} split.json#dev` }
      : readJsonFile<AdaptationAllowlist>(resolve(allowlistFlag));
  const prompts = flags.has('prompts')
    ? readJsonFile<PromptCandidate[]>(resolve(flags.get('prompts') as string))
    : [{ id: 'shipped-stub', template: 'the shipped prompt; not measured in an offline pass' }];
  const routes = flags.has('routes') ? readJsonFile<RouteOption[]>(resolve(flags.get('routes') as string)) : [];
  const evidenceFlag = flags.get('evidence');
  const evidence =
    evidenceFlag === undefined || evidenceFlag === 'true'
      ? null
      : readJsonFile<DevEvidence>(resolve(evidenceFlag));
  const traces = readJsonFile<TaskRunRecord[]>(resolve(tracesFlag));
  const tasks = loadTasks(at.dir, at.corpus);
  const byId = new Map(tasks.map((task) => [task.manifest.id, task]));
  const acceptance: Record<string, string> = {};
  for (const id of allowlist.tasks) {
    const task = byId.get(id);
    if (task !== undefined) {
      acceptance[id] = task.hash;
    }
  }
  const config = resolveConfiguration({
    id: flags.get('config') ?? 'D',
    environment: 'sandbox',
    sets: [...new Set(tasks.map((task) => task.manifest.set))],
  });
  const memoryFlag = flags.get('memory');
  const memorySnapshot =
    memoryFlag === undefined || memoryFlag === 'true'
      ? 'no frozen memory supplied'
      : readFileSync(resolve(memoryFlag), 'utf8');

  const run = await runAdaptation({
    traces,
    split,
    allowlist,
    prompts,
    routes,
    acceptance,
    configs: { [config.id]: sha256(config.log.join('\n')) },
    policy: flags.get('policy') ?? 'deny-by-default (benchmark default)',
    memorySnapshot,
    current,
    canonicalSplitDigest,
    evidence,
    // Offline default: no rerun, no model measurement, so nothing is claimed kept.
    validateLesson: () => Promise.resolve(false),
    measureDev: () => Promise.resolve(0),
    qualityFloor: Number(flags.get('quality-floor') ?? '0.5'),
    capUsd: Number(flags.get('cap-usd') ?? '0'),
    now: () => new Date().toISOString(),
  });

  for (const step of run.steps) {
    console.log(`${String(step.number)}. ${step.name} — ${step.detail}`);
  }
  for (const change of run.beforeAfter) {
    console.log(
      `  ${change.kept ? 'KEPT   ' : 'dropped'} ${change.kind} ${change.id}: ` +
        `${change.before === null ? 'n/a' : String(change.before)} -> ` +
        `${change.after === null ? 'n/a' : String(change.after)} — ${change.reason}`,
    );
  }
  console.log(
    `mode: ${run.freeze.source}${run.freeze.final ? '' : ' (labelled preflight; not a final freeze)'}`,
  );
  console.log(`freeze ${run.freeze.hash}`);
  console.log(
    `held-out ${run.preflight.heldOut}; ready to freeze ${String(run.preflight.readyToFreeze)}; ` +
      `ready for test ${String(run.preflight.readyForTest)}`,
  );
  for (const blocker of run.preflight.blockers) {
    console.error(`  blocker: ${blocker}`);
  }
  const outDir = resolve(flags.get('out') ?? join(at.dir, '.out', 'adaptation'));
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'adaptation.json'), `${JSON.stringify(run, null, 2)}\n`, 'utf8');
  console.log(`adaptation: ${join(outDir, 'adaptation.json')}`);
  if (flags.get('confirm-freeze') === 'true') {
    if (evidence === null) {
      console.error(
        'freeze refused — the offline preflight (no --evidence) cannot authorize a final freeze. Pass ' +
          '--evidence with recorded same-task reruns and paired prompt measurements from approved dev runs.',
      );
      return 1;
    }
    writeFileSync(join(outDir, 'freeze.json'), `${JSON.stringify(run.freeze, null, 2)}\n`, 'utf8');
    console.log(`freeze: ${join(outDir, 'freeze.json')}`);
  } else {
    console.log('freeze NOT written — pass --confirm-freeze to write a final freeze (requires --evidence)');
  }
  return run.preflight.blockers.length === 0 ? 0 : 1;
}

/** `adapt-preflight`: check a written freeze against the split and allowlist; never run the test split. */
function commandAdaptPreflight(at: CorpusAt, flags: Map<string, string>): number {
  const freezeFlag = flags.get('freeze');
  if (freezeFlag === undefined || freezeFlag === 'true') {
    console.error('adapt-preflight refused — pass --freeze <freeze.json>');
    return 1;
  }
  const freeze = readJsonFile<AdaptationFreeze>(resolve(freezeFlag));
  // Same identity rule as `adapt`: a supplied split must be the canonical one.
  const canonicalSplit = readJsonFile<RecordedSplit>(join(at.dir, SPLIT_FILE));
  const canonicalSplitDigest = sha256(canonicalJson(canonicalSplit));
  const suppliedSplit = flags.get('split');
  if (suppliedSplit !== undefined && suppliedSplit !== 'true') {
    if (sha256(canonicalJson(readJsonFile<RecordedSplit>(resolve(suppliedSplit)))) !== canonicalSplitDigest) {
      console.error('adapt-preflight refused — the supplied split differs from the canonical corpus split');
      return 1;
    }
  }
  const split = canonicalSplit;
  const current = {
    checksums: sha256(canonicalJson(readJsonFile(join(at.dir, CHECKSUMS_FILE)))),
    split: canonicalSplitDigest,
  };
  const allowlistFlag = flags.get('allowlist');
  const allowlist: AdaptationAllowlist =
    allowlistFlag === undefined || allowlistFlag === 'true'
      ? { tasks: split.dev, source: `${at.corpus} split.json#dev` }
      : readJsonFile<AdaptationAllowlist>(resolve(allowlistFlag));
  const result = adaptationPreflight({ freeze, split, allowlist, current });
  console.log(`adapt-preflight — held-out ${result.heldOut}`);
  console.log(`  ready to freeze: ${String(result.readyToFreeze)}`);
  console.log(`  ready for test:  ${String(result.readyForTest)} (the test split is not run by this command)`);
  for (const blocker of result.blockers) {
    console.error(`  blocker: ${blocker}`);
  }
  return result.blockers.length === 0 ? 0 : 1;
}

/**
 * `capstone-preflight`: the seven-step loop against **local Docker Compose** — deploy, a benign
 * configuration mismatch, diagnose, deterministic repair, independent fixture review, a scripted
 * offline approval (the real approval stays pending), verified redeploy and a retrievable lesson.
 * It starts a container, so it requires `--confirm-docker`; it never prunes or touches another project.
 */
async function commandCapstonePreflight(root: string, flags: Map<string, string>): Promise<number> {
  if (flags.get('confirm-docker') !== 'true') {
    console.error(
      'capstone-preflight refused — pass --confirm-docker. It starts one unique local Compose project ' +
        '(node:22-alpine) and removes only that project afterwards.',
    );
    return 1;
  }
  const parent = resolve(flags.get('out') ?? join(root, '.out', 'capstone-preflight'));
  let repairAgent: ModelRepairAgent | undefined;
  let ledgerPath: string | null = null;
  if (flags.get('model') === 'true') {
    if (flags.get('confirm-live') !== 'true' || (process.env.LIVE_MODEL ?? '').trim() !== '1') {
      console.error(
        'capstone-preflight refused — --model calls a real model: it needs --confirm-live and LIVE_MODEL=1',
      );
      return 1;
    }
    const passCap = requiredPositive(process.env, 'LIVE_PASS_CAP_USD');
    const routeCap = requiredPositive(process.env, 'LIVE_BUDGET_CAP_USD');
    const passPath = join(root, '.out', PASS_LEDGER_FILE);
    const ledger = readPassLedger(passPath);
    const decision = passPreflight({
      tasks: 1,
      configs: 1,
      repeats: 1,
      routesPerRun: 1,
      perRouteCapUsd: routeCap,
      ceilingUsd: passCap,
      spentUsd: ledger.spentUsd,
    });
    console.log(decision.line);
    if (!decision.allowed) {
      console.error(`capstone-preflight refused — ${decision.reason}`);
      return 1;
    }
    const coder = liveRouteFrom(process.env, 'MODEL_');
    const budget = {
      maxTokens: Number(process.env.LIVE_BUDGET_TOKENS ?? 2_048),
      capUsd: routeCap,
    };
    repairAgent = new ModelRepairAgent(routeModel(coder, budget, 2_048), 'live', 'capstone service');
    ledgerPath = passPath;
  }
  const report = await runCapstonePreflight({
    workDir: parent,
    ...(repairAgent === undefined ? {} : { repairAgent }),
  });
  for (const line of renderCapstonePreflight(report)) {
    console.log(line);
  }
  // Each run keeps its own directory; a failed run is never deleted by a retry.
  mkdirSync(report.workDir, { recursive: true });
  writeFileSync(join(report.workDir, 'preflight.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  mkdirSync(parent, { recursive: true });
  writeFileSync(join(parent, 'latest.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(`preflight: ${join(report.workDir, 'preflight.json')} (latest: ${join(parent, 'latest.json')})`);
  if (ledgerPath !== null && repairAgent !== undefined) {
    const after = addToPassLedger(ledgerPath, repairAgent.spentUsd(), 1);
    console.log(
      `model-assisted repair spend: $${repairAgent.spentUsd().toFixed(6)}; pass ledger $${after.spentUsd.toFixed(6)}`,
    );
  }
  return report.ok ? 0 : 1;
}

/** The written brief the capstone builds from. The service is deliberately tiny and local. */
const CAPSTONE_LIVE_BRIEF =
  'A small invoice API for a SaaS billing product. It serves one already-authenticated tenant on ' +
  '127.0.0.1 only. GET /health returns "ok"; every other path returns the product message from its ' +
  'configuration. It reads its port and message from config.json, has no database, no outbound network ' +
  'calls, and needs no third-party packages.';

function offlineCapstoneRoute(model: string, family: string): ReturnType<typeof liveRouteFrom> {
  return {
    provider: 'openai',
    model,
    family,
    apiKey: 'never-sent',
    baseUrl: 'https://capstone.invalid',
    inputPerMillion: 1,
    outputPerMillion: 2,
  };
}

/**
 * `capstone-live`: the production capstone — image builder, Compose provider, deployment service,
 * durable approvals and real memory retrieval. Offline mode uses a labelled deterministic fake model
 * and scripts the approval (labelled); live mode calls real routes and leaves the approval pending.
 */
async function commandCapstoneLive(root: string, flags: Map<string, string>): Promise<number> {
  if (flags.get('confirm-docker') !== 'true') {
    console.error(
      'capstone-live refused — pass --confirm-docker. It builds a local image and runs one unique local ' +
        'Compose project, removing only that project afterwards.',
    );
    return 1;
  }
  const mode = flags.get('mode') ?? 'offline';
  if (mode !== 'offline' && mode !== 'live') {
    console.error(`capstone-live refused — --mode must be offline or live (got '${mode}')`);
    return 1;
  }
  let coder: ReturnType<typeof liveRouteFrom>;
  let reviewer: ReturnType<typeof liveRouteFrom>;
  let budget: { maxTokens: number; capUsd: number };
  let pass: { path: string; spentUsd: number; runs: number; ceilingUsd: number } | null = null;
  if (mode === 'live') {
    if ((process.env.LIVE_MODEL ?? '').trim() !== '1') {
      console.error('capstone-live refused — --mode live needs LIVE_MODEL=1');
      return 1;
    }
    if (flags.get('confirm-live') !== 'true') {
      console.error('capstone-live refused — --mode live calls real models and needs --confirm-live');
      return 1;
    }
    const passCap = requiredPositive(process.env, 'LIVE_PASS_CAP_USD');
    const routeCap = requiredPositive(process.env, 'LIVE_BUDGET_CAP_USD');
    const passPath = join(root, '.out', PASS_LEDGER_FILE);
    const ledger = readPassLedger(passPath);
    const decision = passPreflight({
      tasks: 1,
      configs: 1,
      repeats: 1,
      routesPerRun: 2,
      perRouteCapUsd: routeCap,
      ceilingUsd: passCap,
      spentUsd: ledger.spentUsd,
    });
    console.log(decision.line);
    if (!decision.allowed) {
      console.error(`capstone-live refused — ${decision.reason}`);
      return 1;
    }
    coder = liveRouteFrom(process.env, 'MODEL_');
    const reviewerRoute = liveReviewerRouteFrom(process.env, true);
    if (reviewerRoute === undefined) {
      console.error('capstone-live refused — an independent reviewer route is required');
      return 1;
    }
    if (reviewerRoute.family === coder.family) {
      console.error(
        `capstone-live refused — the reviewer family '${reviewerRoute.family}' equals the coder family`,
      );
      return 1;
    }
    reviewer = reviewerRoute;
    budget = {
      maxTokens: Number(process.env.LIVE_BUDGET_TOKENS ?? 32_768),
      capUsd: routeCap,
    };
    pass = { path: passPath, spentUsd: ledger.spentUsd, runs: ledger.runs, ceilingUsd: passCap };
  } else {
    coder = offlineCapstoneRoute('capstone-offline-coder', 'offline-coder-family');
    reviewer = offlineCapstoneRoute('capstone-offline-reviewer', 'offline-reviewer-family');
    // A modelled cap only: the offline fake is priced so the gateway's own budget check runs, and the
    // state records the modelled cost with `spentUsd: 0` because no provider was called.
    budget = { maxTokens: 10_000, capUsd: 0.01 };
  }

  const parent = resolve(flags.get('out') ?? join(root, '.out', 'capstone-live'));
  const report = await runCapstoneLive({
    workDir: parent,
    brief: {
      projectId: 'capstone-invoice-api',
      productName: 'Invoice API',
      brief: CAPSTONE_LIVE_BRIEF,
    },
    coder,
    reviewer,
    budget,
    mode,
    ...(mode === 'offline' && flags.get('leave-pending') !== 'true'
      ? {
          scriptedDecision: {
            actor: 'owner@local',
            outcome: 'approved' as const,
            rationale: 'offline preflight: a labelled scripted decision, not a human approval',
          },
        }
      : {}),
  });
  for (const line of renderCapstoneLive(report)) {
    console.log(line);
  }
  mkdirSync(parent, { recursive: true });
  writeFileSync(join(parent, 'latest.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  if (pass !== null) {
    const after = addToPassLedger(pass.path, report.state.costUsd, 1);
    console.log(
      `live pass ledger: $${report.state.costUsd.toFixed(6)} this capstone, $${after.spentUsd.toFixed(6)} of ` +
        `$${pass.ceilingUsd.toFixed(6)} (LIVE_PASS_CAP_USD)`,
    );
  }
  return report.ok || report.state.phase === 'awaiting-approval' ? 0 : 1;
}

async function commandCapstoneResume(flags: Map<string, string>): Promise<number> {
  const workdir = flags.get('workdir');
  if (workdir === undefined || workdir === 'true') {
    console.error('capstone-resume refused — pass --workdir <the run state directory>');
    return 1;
  }
  const report = await resumeCapstoneLive({ workDir: resolve(workdir) });
  for (const line of renderCapstoneLive(report)) {
    console.log(line);
  }
  return report.ok || report.state.phase === 'awaiting-approval' ? 0 : 1;
}

function commandCapstoneDecide(flags: Map<string, string>): number {
  const workdir = flags.get('workdir');
  const actor = flags.get('actor');
  const outcome = flags.get('outcome');
  const rationale = flags.get('rationale');
  if (
    workdir === undefined ||
    workdir === 'true' ||
    actor === undefined ||
    actor === 'true' ||
    rationale === undefined ||
    rationale === 'true' ||
    (outcome !== 'approved' && outcome !== 'denied')
  ) {
    console.error(
      'capstone-decide refused — pass --workdir <dir> --actor <a> --outcome approved|denied --rationale <r>',
    );
    return 1;
  }
  const record = decideCapstone({
    workDir: resolve(workdir),
    actor,
    outcome,
    rationale,
  });
  console.log(
    `approval ${record.id}: ${String(record.outcome)} by ${String(record.actor)} (${String(record.role)}) — ${String(record.rationale)}`,
  );
  console.log('run `capstone-resume --workdir <dir>` to apply the decision');
  return 0;
}

async function commandTrain(root: string, flags: Map<string, string>): Promise<number> {
  const tracesPath = flags.get('traces');
  if (tracesPath === undefined) {
    console.error('train refused — pass --traces <results.json> from a dev run');
    return 1;
  }
  const ports = flags.get('ports') ?? 'stub';
  if (ports !== 'stub') {
    console.error(
      `train refused — the "${ports}" ports would re-run a failed task through the agent path and measure dev ` +
        'prompts with live model calls. That is a live dev run: it needs the owner’s confirmation and a token cap.',
    );
    return 1;
  }

  const tasks = loadTasks(root);
  const split = readJsonFile<RecordedSplit>(join(root, SPLIT_FILE));
  const traces = readJsonFile<Parameters<typeof runTrainingPipeline>[0]['traces']>(resolve(tracesPath));
  const routesPath = flags.get('routes');
  const routes: RouteOption[] = routesPath === undefined ? [] : readJsonFile<RouteOption[]>(resolve(routesPath));
  const candidates: PromptCandidate[] = [
    { id: 'stub-candidate', template: 'a candidate written by the stub port, never measured against a model' },
  ];

  const run = await runTrainingPipeline({
    traces,
    split,
    // The stub ports are named as such: nothing validated a lesson and nothing measured a prompt, so
    // every lesson is dropped and no prompt refinement is accepted. That is the honest default.
    validateLesson: () => Promise.resolve(false),
    candidates,
    measureDev: () => Promise.resolve(0),
    routes,
    qualityFloor: 0.5,
    capUsd: Number.parseFloat(flags.get('cap-usd') ?? '0'),
    memorySnapshot: `stub snapshot over ${String(tasks.length)} task(s)`,
    policy: 'stub policy',
    now: () => new Date().toISOString(),
  });

  for (const line of run.log) {
    console.log(`  ${line}`);
  }
  const outDir = flags.get('out') ?? join(root, '.out', 'training');
  mkdirSync(outDir, { recursive: true });
  const path = join(outDir, 'training.json');
  writeFileSync(path, `${JSON.stringify({ ...run, ports }, null, 2)}\n`, 'utf8');
  console.log(`training: ${path}`);
  console.log(
    'training is dev-only: no test-split failure can enter the lessons store, and no foundation model is trained.',
  );
  return 0;
}

/**
 * `harness`: validate an editable harness tree, or print an experience-library index. No model is
 * called and nothing is written. The validator is the three discard rules a proposal must pass before
 * it is probed (`benchmark/src/harness.ts`).
 */
function commandHarness(flags: Map<string, string>): number {
  const compose = flags.get('compose');
  if (compose !== undefined && compose !== 'true') {
    const inputPath = flags.get('input');
    const outPath = flags.get('out');
    if (
      inputPath === undefined ||
      inputPath === 'true' ||
      outPath === undefined ||
      outPath === 'true'
    ) {
      console.error('harness --compose refused — pass --compose <dir> --input <file> --out <dir>');
      return 1;
    }
    const base = loadHarnessDirectory(resolve(compose));
    const baseValidation = validateHarness(base);
    if (!baseValidation.ok) {
      console.error(`harness --compose refused — the base harness does not validate:`);
      for (const problem of baseValidation.problems) {
        console.error(`  ${problem}`);
      }
      return 1;
    }
    const parsed = parseHarnessLearningInput(readJsonFile<unknown>(resolve(inputPath)));
    const probes: HarnessProbe[] = [];
    for (const [index, probe] of parsed.probes.entries()) {
      let harness: Harness;
      try {
        harness = applyHarnessEdits(base, probe.candidate.edits);
      } catch (error) {
        console.error(
          `harness --compose refused — probe ${String(index)} (${probe.candidate.scope}): ` +
            `${error instanceof Error ? error.message : String(error)}`,
        );
        return 1;
      }
      const validation = validateHarness(harness);
      if (!validation.ok) {
        console.error(
          `harness --compose refused — probe ${String(index)} (${probe.candidate.scope}) does not validate:`,
        );
        for (const problem of validation.problems) {
          console.error(`  ${problem}`);
        }
        return 1;
      }
      probes.push({
        candidate: probe.candidate,
        harness,
        report: probe.report,
        contrast: behaviouralContrast(
          parsed.reference,
          probe.report,
          harnessDiff(base, harness).map((change) => change.path),
        ),
      });
    }
    const composed = composeHarness(base, probes);
    const outDir = resolve(outPath);
    writeHarnessDirectory(outDir, composed.harness);
    writeFileSync(
      join(outDir, 'decisions.json'),
      `${JSON.stringify({ keptBase: composed.keptBase, decisions: composed.decisions }, null, 2)}\n`,
      'utf8',
    );
    for (const decision of composed.decisions) {
      console.log(`  ${decision.action.padEnd(8)} ${decision.path}: ${decision.evidence}`);
    }
    console.log(
      composed.keptBase
        ? 'harness: KEEP_BASE (no edit was supported)'
        : `harness: composed into ${outDir}`,
    );
    console.log(`decisions: ${join(outDir, 'decisions.json')}`);
    return 0;
  }
  const dir = flags.get('dir');
  if (dir !== undefined && dir !== 'true') {
    const harness = loadHarnessDirectory(resolve(dir));
    const validation = validateHarness(harness);
    if (!validation.ok) {
      console.error(`harness FAILED — ${String(validation.problems.length)} problem(s) in ${dir}`);
      for (const problem of validation.problems) {
        console.error(`  ${problem}`);
      }
      return 1;
    }
    console.log(
      `harness OK — ${String(harness.files.length)} file(s) on the surface: ` +
        HARNESS_COMPONENTS.map((component) => component.name).join(', '),
    );
    return 0;
  }
  const library = flags.get('library');
  if (library !== undefined && library !== 'true') {
    console.log(renderLibrary(readHarnessLibrary(resolve(library))));
    return 0;
  }
  console.error('harness refused — pass --dir <path> to validate a tree, or --library <file> to print an index');
  return 1;
}

async function commandSelfTest(root: string): Promise<number> {
  const checks = await runHarnessSelfTest({ benchmarkRoot: root });
  console.log('benchmark harness self-test:');
  let failed = 0;
  for (const check of checks) {
    console.log(`  ${check.ok ? 'OK  ' : 'FAIL'}  ${check.name}`);
    if (!check.ok) {
      failed += 1;
      console.error(`        ${check.detail}`);
    }
  }
  if (failed > 0) {
    console.error(`benchmark self-test FAILED — ${String(failed)} of ${String(checks.length)} check(s) failed.`);
    return 1;
  }
  console.log(
    `benchmark self-test OK — ${String(checks.length)} check(s) passed, including the refusals. ` +
      'The test split was not run.',
  );
  return 0;
}

/**
 * The live gate: what this environment would do with a live run, and whether the wiring above the
 * model works — with a deterministic fake model and no network. It never spends anything.
 */
async function commandVerifyLive(root: string): Promise<number> {
  for (const line of renderLiveEnv(process.env)) {
    console.log(line);
  }
  const verdict = liveEnvVerdict(process.env, root);
  console.log(`  LIVE_MODEL                 ${verdict.gate}`);
  console.log(`  routes + budget            ${verdict.routes}`);
  console.log('');

  const checks = await runLiveVerification({ benchmarkRoot: root });
  console.log('live wiring, deterministic fake model, no network:');
  let failed = 0;
  for (const check of checks) {
    console.log(`  ${check.ok ? 'OK  ' : 'FAIL'}  ${check.name}`);
    if (!check.ok) {
      failed += 1;
      console.error(`        ${check.detail}`);
    }
  }
  if (failed > 0) {
    console.error(`verify:live FAILED — ${String(failed)} of ${String(checks.length)} check(s) failed.`);
    return 1;
  }
  console.log(
    `verify:live OK — ${String(checks.length)} check(s). No model was called and no request left this machine; ` +
      'the Docker-gated acceptance suite proves the image, and this proves the wiring above it.',
  );
  return 0;
}

/**
 * `benchmark/.out` housekeeping. Clean is the default action; `--keep` turns it into a report, which is
 * what makes it safe to look before a delete that cannot be undone. The pass ledger always survives.
 */
function commandClean(root: string, flags: Map<string, string>): number {
  const report = cleanOut(root, { keep: flags.get('keep') === 'true' });
  console.log(renderClean(report));
  return 0;
}

/**
 * `discriminate`: every hidden suite, run against its task's **unmodified** snapshot, must fail.
 *
 * A suite that already passes over the pristine snapshot measures nothing — the last live pass recorded
 * `004` satisfying its acceptance in runs that wrote no files at all. The exit code is 1 unless every
 * suite fails, and the score roots are scratch under `benchmark/.out`, which `clean` housekeeps (the
 * pass ledger is the one file it keeps). No model is called, no network is opened, no container starts.
 */
async function commandDiscriminate(root: string, at: CorpusAt, flags: Map<string, string>): Promise<number> {
  // A strict parse: `parseInt('abc')` is `NaN`, and `spawnSync({ timeout: NaN })` disables the gate's
  // timeout entirely, so a suite that hangs would never be killed. A bad value is refused here.
  const timeoutRaw = flags.get('timeout-ms') ?? '120000';
  const timeoutMs = Number(timeoutRaw);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
    console.error(`discriminate refused — --timeout-ms must be an integer >= 1 (got '${timeoutRaw}')`);
    return 1;
  }
  const scoreRoot =
    flags.get('score-root') ?? join(root, '.out', at.corpus === 'heldout' ? 'discriminate-heldout' : 'discriminate');
  const onlySets = parseSets(flags);
  if (onlySets === null || setsOutside(at, onlySets).length > 0) {
    console.error(
      `discriminate refused — --sets must name sets of the ${at.corpus} corpus: ${CORPUS_SETS[at.corpus].join(', ')}`,
    );
    return 1;
  }
  // The calibration task rides along with the benchmark corpus's full check; it belongs to no corpus.
  const tasks =
    onlySets === undefined
      ? [...loadTasks(at.dir, at.corpus), ...(at.corpus === 'benchmark' ? loadCalibrationTasks(root) : [])]
      : loadTasks(at.dir, at.corpus).filter((task) => onlySets.includes(task.manifest.set));
  // A semester task may carry a Python hidden suite; the per-task runner dispatches on the suite's
  // extension, so a mixed corpus is measured with the interpreter each task needs.
  const runner = perTaskSuiteRunner({ scoreRoot, timeoutMs });
  const report = await runDiscrimination({ tasks, scoreRoot, runner });
  console.log(renderDiscrimination(report));
  if (report.nonDiscriminating.length > 0) {
    console.error(
      `benchmark discriminate FAILED — ${String(report.nonDiscriminating.length)} suite(s) pass on the ` +
        `unmodified snapshot and can measure nothing: ${report.nonDiscriminating.join(', ')}`,
    );
  }
  if (report.unmeasurable.length > 0) {
    console.error(
      `benchmark discriminate INCOMPLETE — ${String(report.unmeasurable.length)} suite(s) could not be ` +
        `run to a verdict: ${report.unmeasurable.join(', ')}`,
    );
  }
  if (report.unreachable.length > 0) {
    console.error(
      `benchmark discriminate FAILED — ${String(report.unreachable.length)} suite(s) do not pass on their ` +
        `own task’s reference implementation, so no run can satisfy them: ${report.unreachable.join(', ')}`,
    );
  }
  if (report.brokenVisible.length > 0) {
    console.error(
      `benchmark discriminate FAILED — ${String(report.brokenVisible.length)} task(s) ship visible tests that ` +
        `fail on the snapshot or with the reference, so the suite check would block correct work: ` +
        report.brokenVisible.join(', '),
    );
  }
  if (!report.ok) {
    return 1;
  }
  console.log(
    'benchmark discriminate OK — every hidden suite fails on the pristine snapshot, so a pass over it is ' +
      'evidence that a run changed something.',
  );
  return 0;
}

/**
 * `--sets a,b`: `undefined` when absent, `null` when it names a set that does not exist (or none), so a typo
 * is refused rather than silently selecting nothing — or, worse, everything.
 */
function parseSets(flags: Map<string, string>): readonly TaskSet[] | undefined | null {
  const raw = flags.get('sets');
  if (raw === undefined) {
    return undefined;
  }
  const named = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  return named.length > 0 && named.every((set) => TASK_SETS.includes(set as TaskSet)) ? (named as TaskSet[]) : null;
}

/**
 * `--tasks a,b`: the exact task ids a scoped re-run selects. Absent means no id filter; an empty list
 * is refused by the caller, so a `--tasks` typo cannot silently select nothing.
 */
function parseTaskIds(flags: Map<string, string>): readonly string[] | undefined {
  const raw = flags.get('tasks');
  if (raw === undefined) {
    return undefined;
  }
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

/**
 * `compare`: the paired, per-task comparison of two configurations' results — the difference in
 * success rate, a bootstrap 95% interval over tasks, the ratio, and a sign test. With `--criterion` it
 * states whether a pre-registered minimum difference was met, and says so either way.
 */
function commandCompare(flags: Map<string, string>): number {
  const leftFlag = flags.get('left');
  const rightFlag = flags.get('right');
  if (leftFlag === undefined || rightFlag === undefined) {
    console.error('compare refused — pass --left <results.json>[,...] and --right <results.json>[,...]');
    return 1;
  }
  const onlySets = parseSets(flags);
  if (onlySets === null) {
    console.error(`compare refused — --sets must name sets from: ${TASK_SETS.join(', ')}`);
    return 1;
  }
  // A criterion stated over some sets is computed over exactly those: the first pre-registered criterion
  // never pools the multi-file set's records with its own.
  const load = (paths: string): TaskRunRecord[] =>
    paths
      .split(',')
      .filter((path) => path.trim() !== '')
      .flatMap((path) => readJsonFile<TaskRunRecord[]>(resolve(path.trim())))
      .filter((record) => onlySets === undefined || onlySets.includes(record.taskSet));
  const criterion = flags.has('criterion') ? Number(flags.get('criterion')) : null;
  if (criterion !== null && !Number.isFinite(criterion)) {
    console.error('compare refused — --criterion must be a number (0.40 is forty percentage points)');
    return 1;
  }
  const criterionLower = flags.has('criterion-lower') ? Number(flags.get('criterion-lower')) : null;
  if (criterionLower !== null && !Number.isFinite(criterionLower)) {
    console.error('compare refused — --criterion-lower must be a number (0 asks the interval to exclude zero)');
    return 1;
  }
  const ceiling = flags.has('ceiling') ? Number(flags.get('ceiling')) : null;
  if (ceiling !== null && !(Number.isFinite(ceiling) && ceiling > 0 && ceiling <= 1)) {
    console.error('compare refused — --ceiling must be a success rate in (0, 1] (0.85 is 85%)');
    return 1;
  }
  const seed = flags.get('seed');
  const result = comparePaired(load(leftFlag), load(rightFlag), seed === undefined ? {} : { seed });
  const verdicts = judgeCriteria(result, {
    ...(criterion === null ? {} : { minDifference: criterion }),
    ...(criterionLower === null ? {} : { lowerBoundAbove: criterionLower }),
    ...(ceiling === null ? {} : { ceiling }),
  });
  const verdictText = (verdict: CriterionVerdict): string => verdict.toUpperCase();
  const points = (value: number): string => `${value >= 0 ? '+' : ''}${(value * 100).toFixed(1)} pp`;
  console.log(`paired comparison over ${String(result.tasks.length)} task(s): ${result.left} vs ${result.right}`);
  for (const task of result.tasks) {
    console.log(
      `  ${task.taskId.padEnd(44)} ${result.left} ${task.left.toFixed(2)} (n=${String(task.leftRuns)})  ` +
        `${result.right} ${task.right.toFixed(2)} (n=${String(task.rightRuns)})  ${points(task.right - task.left)}`,
    );
  }
  console.log(`${result.left} taskSuccess ${result.leftRate.toFixed(3)}; ${result.right} ${result.rightRate.toFixed(3)}`);
  console.log(
    `difference ${points(result.difference)}; bootstrap 95% interval [${points(result.bootstrap.low)}, ` +
      `${points(result.bootstrap.high)}] over ${String(result.bootstrap.resamples)} task resamples (seed ${result.bootstrap.seed})`,
  );
  console.log(`ratio ${result.ratio === null ? 'undefined (left rate is 0)' : result.ratio.toFixed(2)}`);
  console.log(
    `sign test: ${result.right} better on ${String(result.signTest.rightBetter)}, ${result.left} better on ` +
      `${String(result.signTest.leftBetter)}, ${String(result.signTest.ties)} tie(s); two-sided p = ${result.signTest.pValue.toFixed(4)}`,
  );
  if (verdicts.ceilingReached && ceiling !== null) {
    console.log(
      `${result.left} taskSuccess ${result.leftRate.toFixed(3)} is at or above the pre-registered ceiling ` +
        `${ceiling.toFixed(2)}: the criteria are not measurable here, neither met nor unmet`,
    );
  }
  if (criterion !== null && verdicts.difference !== null) {
    console.log(
      `pre-registered criterion ${result.right} - ${result.left} >= ${points(criterion)}: ` +
        `${verdictText(verdicts.difference)} (measured ${points(result.difference)})`,
    );
  }
  if (criterionLower !== null && verdicts.lowerBound !== null) {
    console.log(
      `pre-registered criterion: the bootstrap 95% lower bound of ${result.right} - ${result.left} > ` +
        `${points(criterionLower)}: ${verdictText(verdicts.lowerBound)} (measured ${points(result.bootstrap.low)})`,
    );
  }
  const out = flags.get('out');
  if (out !== undefined) {
    mkdirSync(dirname(resolve(out)), { recursive: true });
    writeFileSync(
      resolve(out),
      `${JSON.stringify({ ...result, criterion, criterionLower, ceiling, verdicts }, null, 2)}\n`,
      'utf8',
    );
    console.log(`written: ${resolve(out)}`);
  }
  return 0;
}

/**
 * `route --rules <file>`: where a router rules file sends each dev task, offline — no model, no run, nothing
 * written (`offline-route.ts`). The dev split only: a router's rules are written from dev evidence alone, so
 * the command offers no view of a held-out task's route before that task's run records it.
 */
function commandRoute(root: string, flags: Map<string, string>): number {
  const rulesFlag = flags.get('rules');
  if (rulesFlag === undefined || rulesFlag === 'true') {
    console.error('route refused — pass --rules <file>, a router rules file such as benchmark/routers/router-1.json');
    return 1;
  }
  const onlySets = parseSets(flags);
  if (onlySets === null) {
    console.error(`route refused — --sets must name sets from: ${TASK_SETS.join(', ')}`);
    return 1;
  }
  const rules = parseRouterRules(readJsonFile<unknown>(resolve(rulesFlag)));
  const split = readJsonFile<RecordedSplit>(join(root, SPLIT_FILE));
  const tasks = loadTasks(root).filter(
    (task) =>
      split.dev.includes(task.manifest.id) && (onlySets === undefined || onlySets.includes(task.manifest.set)),
  );
  console.log(renderOfflineRoutes(rules, routeTasksOffline(tasks, rules)));
  return 0;
}

/**
 * `outcomes --in <results.json>[,...] [--fit <out.json>]`: what the routing decisions in a pass's results led
 * to, per router (`outcomes.ts`). With `--fit` it also writes a learned router table, fitted on dev records
 * only, for D's `learned-router` ablation (`LIVE_LEARNED_ROUTER`). Nothing here changes a route.
 */
function commandOutcomes(root: string, flags: Map<string, string>): number {
  const inFlag = flags.get('in');
  if (inFlag === undefined || inFlag === 'true') {
    console.error('outcomes refused — pass --in <results.json>[,...], the results of a C or D pass');
    return 1;
  }
  const fitFlag = flags.get('fit');
  if (fitFlag === 'true') {
    console.error('outcomes refused — --fit needs the file to write the learned table to');
    return 1;
  }
  const records = inFlag
    .split(',')
    .filter((path) => path.trim() !== '')
    .flatMap((path) => readJsonFile<TaskRunRecord[]>(resolve(path.trim())));
  const set = outcomesOf(records);
  console.log(renderOutcomes(set));
  if (fitFlag !== undefined) {
    const fitted = fitFromRecords(records, readJsonFile<RecordedSplit>(join(root, SPLIT_FILE)));
    console.log(renderFit(fitted, set.outcomes.length));
    mkdirSync(dirname(resolve(fitFlag)), { recursive: true });
    writeFileSync(resolve(fitFlag), `${JSON.stringify({ ...fitted.learned, decisions: fitted.decisions }, null, 2)}\n`, 'utf8');
    console.log(`written: ${resolve(fitFlag)}`);
  }
  return 0;
}

function commandProtocol(at: CorpusAt): number {
  const tasks = loadTasks(at.dir, at.corpus);
  const split = readJsonFile<RecordedSplit>(join(at.dir, SPLIT_FILE));
  const description = describeProtocol(split, tasks);
  const lines: string[] = [
    `Protocol ${description.id} — pre-registered ${description.preRegisteredAt}. Nothing is run by this command.`,
    '',
    'Provenance (historical labels are preserved, never rewritten):',
    `  historical C  = ${description.provenance.historicalC}`,
    `  historical D  = ${description.provenance.historicalD}`,
    `  C (revised)   = ${description.provenance.prospectiveCRevised}`,
    '',
    'Arms:',
    ...description.arms.map(
      (arm) => `  ${arm.arm.padEnd(10)} runs configuration ${arm.configurationId}${arm.ablations.length === 0 ? '' : ` (ablations: ${arm.ablations.join(', ')})`}`,
    ),
    '',
    'Categories (planned / actual):',
    ...description.sets.map((set) => {
      const actual = description.actual.bySet[set];
      return `  ${set.padEnd(24)} ${String(description.planned[set]).padStart(3)} / ${String(actual.total).padStart(3)}  (dev ${String(actual.dev)}, test ${String(actual.test)})`;
    }),
    `  ${'total'.padEnd(24)} ${String(Object.values(description.planned).reduce((sum, n) => sum + n, 0)).padStart(3)} / ${String(description.actual.total).padStart(3)}  (dev ${String(description.actual.dev.length)}, test ${String(description.actual.test.length)})`,
    '',
    'Criteria (fixed before the first protocol run):',
    ...description.criteria.map((criterion, index) => `  ${String(index + 1)}. ${criterion}`),
  ];
  console.log(lines.join('\n'));
  return 0;
}

function commandLint(at: CorpusAt): number {
  const report = lintCorpus(at.dir, { corpus: at.corpus });
  console.log(renderLint(report));
  if (!report.ok) {
    console.error(`benchmark lint FAILED — ${String(report.problems.length)} problem(s).`);
    return 1;
  }
  console.log(
    'benchmark lint OK — every task has hidden tests, provenance, a declared policy outcome, no seeded ' +
      'credential-like string, and any repeated-pattern pair is held together by the split.',
  );
  return 0;
}

async function main(): Promise<number> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  const root = rootOf(flags);
  const corpus = parseCorpus(flags.get('corpus'));
  if (corpus === null) {
    console.error(`${command} refused — --corpus must name one of: ${CORPORA.join(', ')}`);
    return 1;
  }
  if (flags.has('corpus') && !CORPUS_COMMANDS.has(command)) {
    console.error(
      `${command} refused — it acts on the benchmark corpus only; --corpus is for ${[...CORPUS_COMMANDS].join(', ')}`,
    );
    return 1;
  }
  const at: CorpusAt = { corpus, dir: corpusRoot(root, corpus) };
  switch (command) {
    case 'tasks':
      return commandTasks(at);
    case 'record':
      return commandRecord(at);
    case 'check':
      return commandCheck(at);
    case 'freeze':
      return commandFreeze(at, flags);
    case 'lint':
      return commandLint(at);
    case 'discriminate':
      return await commandDiscriminate(root, at, flags);
    case 'clean':
      return commandClean(root, flags);
    case 'run':
      return commandRun(root, at, flags);
    case 'capstone':
      return await commandCapstone(root, flags);
    case 'calibrate':
      return await commandCalibrate(root, flags);
    case 'learn':
      return commandLearn(root, flags);
    case 'compare':
      return commandCompare(flags);
    case 'route':
      return commandRoute(root, flags);
    case 'protocol':
      return commandProtocol(at);
    case 'outcomes':
      return commandOutcomes(root, flags);
    case 'adapt':
      return await commandAdapt(at, flags);
    case 'adapt-preflight':
      return commandAdaptPreflight(at, flags);
    case 'capstone-preflight':
      return await commandCapstonePreflight(root, flags);
    case 'capstone-live':
      return await commandCapstoneLive(root, flags);
    case 'capstone-resume':
      return await commandCapstoneResume(flags);
    case 'capstone-decide':
      return commandCapstoneDecide(flags);
    case 'train':
      return commandTrain(root, flags);
    case 'harness':
      return commandHarness(flags);
    case 'self-test':
      return await commandSelfTest(root);
    case 'verify-live':
      return await commandVerifyLive(root);
    default:
      console.log(usage());
      return command === 'help' || command === '--help' ? 0 : 1;
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
