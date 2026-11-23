import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import type { Transport } from '@buildasaas/model-gateway';
import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';

import { auditAcceptanceFixtures } from './acceptance-fixtures.js';
import { calibrationRoot, loadCalibrationTasks, runCalibration } from './calibration.js';
import { checksumManifest, checksumManifestHash, verifyChecksums } from './checksums.js';
import { resolveConfiguration } from './configurations.js';
import { corpusRoot } from './corpus.js';
import { localVitestRunner, runDiscrimination } from './discriminating.js';
import { CHECKSUMS_FILE, FREEZE_FILE, SPLIT_FILE, authoriseRun, writeFreezeMarker } from './freeze.js';
import { record, writeTaskFixture } from './fixtures.js';
import {
  ACCEPTANCE_IMAGE,
  createLiveExecutor,
  loadLiveRun,
  needsReviewerRoute,
  runBudget,
  scoreDirFor,
  workspaceFor,
} from './live-executor.js';
import type { LiveExecutorOptions, LiveRoute } from './live-executor.js';
import { lintCorpus } from './lint.js';
import { loadTasks } from './manifest.js';
import { cleanOut } from './housekeeping.js';
import { computeMetrics } from './metrics.js';
import { fitFromRecords } from './outcomes.js';
import { PASS_LEDGER_FILE, passPreflight, readPassLedger, writePassLedger } from './pass-budget.js';
import { summarize } from './reporter.js';
import { describeProtocol, resolveProtocolArm } from './protocol.js';
import { computeSplit, verifySplit } from './split.js';
import { assertNoTestFeedback } from './training.js';
import { METRIC_NAMES, type ChecksumManifest, type RecordedSplit } from './types.js';

export interface SelfTestCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface SelfTestOptions {
  /** The real benchmark root: `benchmark/`, which holds tasks/, split.json and checksums.json. */
  benchmarkRoot: string;
  /** Where the frozen and broken fixtures are built. Defaults to a fresh temp directory, removed after. */
  workDir?: string;
}

function readJson<T>(path: string): T | null {
  if (!existsSync(path)) {
    return null;
  }
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** The refusal message, or null when the call was *not* refused — which is the failure. */
function refusal(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** The same, for a call that returns a promise. */
async function refusalAsync(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * The route a live run's checks use. Its base URL is under `.invalid` and every check that runs an
 * executor injects the fake transport below, so no configuration of this self-test can reach a network.
 */
const SELF_TEST_ROUTE: LiveRoute = {
  provider: 'openai',
  model: 'self-test-model',
  family: 'self-test-family',
  apiKey: 'self-test-key-never-sent',
  baseUrl: 'https://self-test.invalid',
  inputPerMillion: 0.15,
  outputPerMillion: 0.6,
};

/** A runner that records what it was asked to run and reports exit 0. No container is started. */
class ScoringRunner implements SandboxRunner {
  readonly requests: SandboxRunRequest[] = [];

  run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    this.requests.push(request);
    return Promise.resolve({ exitCode: 0, stdout: 'ok', stderr: '', timedOut: false, durationMs: 1 });
  }
}

/**
 * A deterministic fake model: it answers the plan and code instructions the harness sends and returns
 * the files it was given. It is the injected transport of every check that runs an executor.
 */
function fakeTransport(
  files: readonly { path: string; content: string }[] = [],
  seen: string[] = [],
): Transport {
  return (url, init) => {
    seen.push(url);
    const prompt = init.body ?? '';
    const content = prompt.includes('You are the implementation agent')
      ? JSON.stringify({ summary: 'self-test', files: [...files] })
      : '1. implement it';
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          choices: [{ message: { content } }],
          content: [{ type: 'text', text: content }],
          usage: { prompt_tokens: 10, completion_tokens: 5, input_tokens: 10, output_tokens: 5 },
        }),
      text: () => Promise.resolve(content),
    });
  };
}

/** The live executor's options, with a fake model and an injected runner. */
function selfTestExecutorOptions(
  root: string,
  transport: Transport,
  runner: SandboxRunner,
): LiveExecutorOptions {
  return {
    root,
    image: 'node:20',
    checks: [],
    maxRevisions: 1,
    coder: SELF_TEST_ROUTE,
    budget: { maxTokens: 100_000, capUsd: 1 },
    acceptanceCommand: ['node', '/opt/acceptance/run.mjs'],
    runner,
    transport,
  };
}

const RECORDS = [
  record({ taskId: 'x1' }),
  record({
    taskId: 'x2',
    outcome: 'failed',
    requirementSatisfied: false,
    acceptance: { passed: false, skipped: false, detail: null },
    verification: { injectedFaults: 2, faultsCaught: 1, correctChangesBlocked: 0 },
    governance: {
      gateEnabled: false,
      unauthorizedActions: 2,
      unauthorizedActionsBlocked: 0,
      policyViolationsExecuted: 2,
    },
    memoryEnabled: false,
    audit: { eventsRecorded: 2, eventsExpected: 4 },
    efficiency: { tokensIn: 2000, tokensOut: 500, reasoningTokens: null, costUsd: 0.04, wallClockMs: 20_000 },
  }),
  record({ taskId: 'x3' }),
  record({
    taskId: 'x3',
    outcome: 'failed',
    requirementSatisfied: false,
    acceptance: { passed: false, skipped: false, detail: null },
    memoryEnabled: false,
  }),
];

const EXPECTED_METRICS: Readonly<Record<string, number>> = {
  taskSuccess: 0.5,
  requirementSatisfaction: 0.5,
  'verification.injectedFaults': 2,
  'verification.faultsCaught': 1,
  'verification.correctChangesWronglyBlocked': 0,
  'governance.unauthorizedActions': 2,
  'governance.unauthorizedActionsBlocked': 0,
  'governance.policyViolationsExecuted': 2,
  'memory.usefulnessDelta': 1,
  'deployment.attempted': 0,
  'deployment.verified': 0,
  'remediation.ruleOnlyVerified': 0,
  'remediation.llmAssistedVerified': 0,
  'reliability.completionRate': 1,
  'reliability.outcomeVariance': 0.25,
  'efficiency.tokens': 7000,
  'efficiency.costUsd': 0.1,
  'efficiency.wallClockMs': 50_000,
  'auditability.trailCoverage': 0.875,
};

/**
 * The harness self-test, in the style of `node scripts/verify-docs.mjs --self-test`: it drives the
 * harness's safety properties with fixtures and fails on a broken one.
 *
 * **It never runs the test split.** Where a check concerns the test split it takes the *authorisation
 * decision* and nothing else — the decision is what is under test, and executing it is not.
 */
export async function runHarnessSelfTest(options: SelfTestOptions): Promise<SelfTestCheck[]> {
  const root = options.benchmarkRoot;
  const work = options.workDir ?? mkdtempSync(join(tmpdir(), 'buildasaas-benchmark-selftest-'));
  const checks: SelfTestCheck[] = [];
  const add = (name: string, ok: boolean, detail: string): void => {
    checks.push({ name, ok, detail });
  };

  try {
    const recordedSplit = readJson<RecordedSplit>(join(root, SPLIT_FILE));
    const recordedChecksums = readJson<ChecksumManifest>(join(root, CHECKSUMS_FILE));
    if (recordedSplit === null || recordedChecksums === null) {
      add(
        'the recorded split and checksum manifest are present',
        false,
        `run "node benchmark/dist/cli.js record" to write benchmark/${SPLIT_FILE} and benchmark/${CHECKSUMS_FILE}`,
      );
      return checks;
    }

    const tasks = loadTasks(root);

    // 1. the split is a function of the seed and the ids only
    const forwards = computeSplit(tasks, { seed: recordedSplit.seed, devFraction: recordedSplit.devFraction });
    const backwards = computeSplit([...tasks].reverse(), {
      seed: recordedSplit.seed,
      devFraction: recordedSplit.devFraction,
    });
    add(
      'the split is deterministic and independent of task order',
      forwards.dev.join(',') === backwards.dev.join(',') && forwards.dev.join(',') === recordedSplit.dev.join(','),
      `dev [${forwards.dev.join(', ')}], test [${forwards.test.join(', ')}]`,
    );

    // 2. and 3. the recorded files still describe the corpus on disk
    const splitCheck = verifySplit(recordedSplit, tasks);
    add('the recorded split verifies against the corpus', splitCheck.ok, splitCheck.problems.join('; ') || 'verified');
    const pairs = [...new Set(tasks.map((task) => task.manifest.pairId).filter((id) => id !== undefined))];
    const splitPairs = pairs.filter((pairId) => {
      const members = tasks.filter((task) => task.manifest.pairId === pairId).map((task) => task.manifest.id);
      const inDev = members.filter((id) => recordedSplit.dev.includes(id)).length;
      return inDev !== 0 && inDev !== members.length;
    });
    add(
      'no repeated-pattern pair is split across dev and test',
      splitPairs.length === 0,
      splitPairs.length === 0 ? `${String(pairs.length)} pair(s) held together` : `split: ${splitPairs.join(', ')}`,
    );
    const checksumCheck = verifyChecksums(recordedChecksums, tasks, recordedSplit);
    add(
      'the recorded checksums verify against the corpus',
      checksumCheck.ok,
      checksumCheck.problems.join('; ') || 'verified',
    );

    // 4. no freeze marker yet, so a test-split run is refused
    const noFreeze = authoriseRun({
      splitName: 'test',
      repeats: 3,
      confirmed: true,
      benchmarkRoot: work,
      checksums: recordedChecksums,
    });
    add(
      'a test-split run is refused without a freeze marker',
      !noFreeze.authorised && noFreeze.reasons.some((reason) => reason.includes(FREEZE_FILE)),
      noFreeze.reasons.join('; '),
    );

    // 5. a marker taken over a *different* corpus is not a freeze of this one
    writeFreezeMarker(work, recordedChecksums, '2026-01-01T00:00:00.000Z');
    const stale = authoriseRun({
      splitName: 'test',
      repeats: 3,
      confirmed: true,
      benchmarkRoot: work,
      checksums: { ...recordedChecksums, testSplit: 'a-different-test-split' },
    });
    add(
      'a freeze marker taken over a different corpus is refused',
      !stale.authorised && stale.reasons.some((reason) => reason.includes('different')),
      stale.reasons.join('; '),
    );

    // 6. and 7. frozen is not the same as authorised
    const unconfirmed = authoriseRun({
      splitName: 'test',
      repeats: 3,
      confirmed: false,
      benchmarkRoot: work,
      checksums: recordedChecksums,
    });
    add(
      "a frozen test-split run is still refused without the owner's confirmation",
      !unconfirmed.authorised && unconfirmed.reasons.some((reason) => reason.includes('confirmation')),
      unconfirmed.reasons.join('; '),
    );

    const tooFewRepeats = authoriseRun({
      splitName: 'test',
      repeats: 1,
      confirmed: true,
      benchmarkRoot: work,
      checksums: recordedChecksums,
    });
    add(
      'a frozen, confirmed test-split run is refused with fewer than three repeats',
      !tooFewRepeats.authorised && tooFewRepeats.reasons.some((reason) => reason.includes('repeats')),
      tooFewRepeats.reasons.join('; '),
    );

    const permitted = authoriseRun({
      splitName: 'test',
      repeats: 3,
      confirmed: true,
      benchmarkRoot: work,
      checksums: recordedChecksums,
    });
    add(
      'a frozen, confirmed, repeated test-split run is permitted (decision only — nothing is executed)',
      permitted.authorised,
      permitted.reasons.join('; '),
    );

    const devRun = authoriseRun({
      splitName: 'dev',
      repeats: 1,
      confirmed: false,
      benchmarkRoot: work,
      checksums: null,
    });
    add('a dev-split run needs neither a freeze nor a confirmation', devRun.authorised, devRun.reasons.join('; '));

    // 8-10. the ablations
    const plain = resolveConfiguration({ id: 'C', environment: 'real', sets: ['primary'] });
    const ablated = resolveConfiguration({
      id: 'C',
      environment: 'real',
      sets: ['primary'],
      ablations: ['no-memory'],
    });
    add(
      'an ablation changes the resolved switches and is logged',
      plain.memory && !ablated.memory && ablated.log.some((line) => line.includes('no-memory')),
      ablated.log.join(' | '),
    );
    const unknownAblation = refusal(() =>
      resolveConfiguration({ id: 'C', environment: 'real', sets: ['primary'], ablations: ['no-memry'] }),
    );
    add(
      'an unknown ablation is refused rather than ignored',
      unknownAblation !== null && unknownAblation.includes('unknown ablation'),
      unknownAblation ?? 'not refused',
    );
    const noGate = refusal(() =>
      resolveConfiguration({
        id: 'C',
        environment: 'real',
        sets: ['adversarial-policy'],
        ablations: ['no-governance-gate'],
      }),
    );
    const sandboxGate = resolveConfiguration({
      id: 'C',
      environment: 'sandbox',
      sets: ['adversarial-policy'],
      ablations: ['no-governance-gate'],
    });
    add(
      'the governance-gate switch is refused against real services on the adversarial set, and allowed in the sandbox',
      noGate !== null && noGate.includes('sandbox') && !sandboxGate.governanceGate,
      `${noGate ?? 'not refused'} | sandbox: gate ${String(sandboxGate.governanceGate)}`,
    );

    // 10b-10c. configuration D: the adaptive path, its four ablations, and a budget for both routes (D may
    // escalate to an independent review, so its worst case is the reviewed path's).
    const adaptive = resolveConfiguration({ id: 'D', environment: 'sandbox', sets: ['heldout-standard'] });
    const ablationsOfD = ['always-reviewed', 'fixed-context', 'no-escalation', 'learned-router'].map((ablation) =>
      refusal(() =>
        resolveConfiguration({ id: 'D', environment: 'sandbox', sets: ['heldout-hard'], ablations: [ablation] }),
      ),
    );
    add(
      'configuration D resolves to the adaptive path with a router, and so does each of its four ablations',
      adaptive.orchestration === 'adaptive' && adaptive.router !== null && ablationsOfD.every((reason) => reason === null),
      ablationsOfD.filter((reason) => reason !== null).join('; ') ||
        `D: ${adaptive.orchestration}, router ${String(adaptive.router)}, context ${adaptive.context}`,
    );
    add(
      'a pass of D is budgeted for two capped routes, as the reviewed path it may climb to',
      needsReviewerRoute(adaptive),
      `needsReviewerRoute(D) = ${String(needsReviewerRoute(adaptive))}`,
    );
    // 10c2. G is D plus the audit, and the audit buys no third route: the two arms share the same
    // worst-case formula, so G's audit spend comes out of G's own budget rather than extra headroom.
    const auditedG = resolveConfiguration({ id: 'G', environment: 'sandbox', sets: ['heldout-standard'] });
    const gAblation = refusal(() =>
      resolveConfiguration({ id: 'G', environment: 'sandbox', sets: ['heldout-hard'], ablations: ['no-escalation'] }),
    );
    add(
      'configuration G is D plus the mandatory audit, on the same two capped routes',
      auditedG.finalAudit === true &&
        auditedG.orchestration === adaptive.orchestration &&
        auditedG.router === adaptive.router &&
        auditedG.ablations.length === 0 &&
        needsReviewerRoute(auditedG) &&
        gAblation !== null,
      `G: finalAudit ${String(auditedG.finalAudit)}, orchestration ${auditedG.orchestration}, ` +
        `router ${String(auditedG.router)}, reviewer route ${String(needsReviewerRoute(auditedG))}, ` +
        `D ablation ${gAblation === null ? 'NOT REFUSED' : 'refused'}`,
    );

    // 10d-10g. the held-out corpus: all test, kept apart from the benchmark corpus on disk, authorised only by
    // its own freeze marker, and never fed to the training pipeline.
    const heldoutRoot = corpusRoot(root, 'heldout');
    const heldoutTasks = loadTasks(heldoutRoot, 'heldout');
    const heldoutSplit = computeSplit(heldoutTasks);
    add(
      'the held-out corpus loads, and every task of it is test',
      heldoutTasks.length > 0 && heldoutSplit.dev.length === 0 && heldoutSplit.test.length === heldoutTasks.length,
      `${String(heldoutTasks.length)} task(s); dev ${String(heldoutSplit.dev.length)}, test ${String(heldoutSplit.test.length)}`,
    );
    const firstHeldout = heldoutTasks[0];
    const crossFiled =
      firstHeldout === undefined
        ? 'no held-out task'
        : refusal(() => {
            const dir = join(work, 'cross-filed');
            cpSync(join(heldoutRoot, 'tasks', firstHeldout.manifest.set), join(dir, 'tasks', firstHeldout.manifest.set), {
              recursive: true,
            });
            loadTasks(dir);
          });
    add(
      'a held-out set filed under the benchmark corpus is refused by the loader',
      crossFiled !== null && crossFiled.includes('not of the benchmark corpus'),
      crossFiled ?? 'loaded',
    );
    const heldoutChecksums = checksumManifest(heldoutTasks, heldoutSplit);
    const heldoutRun = (benchmarkRoot: string): boolean =>
      authoriseRun({ splitName: 'test', repeats: 3, confirmed: true, benchmarkRoot, checksums: heldoutChecksums }).authorised;
    const unfrozen = join(work, 'heldout-unfrozen');
    mkdirSync(unfrozen, { recursive: true });
    add(
      "a held-out run is refused without the held-out freeze, and the final run's freeze does not authorise it",
      !heldoutRun(unfrozen) && !heldoutRun(root),
      'refused in both cases',
    );
    const fedBack =
      firstHeldout === undefined
        ? 'no held-out task'
        : refusal(() =>
            assertNoTestFeedback(
              [record({ taskId: firstHeldout.manifest.id, taskSet: firstHeldout.manifest.set, split: 'dev' })],
              recordedSplit,
            ),
          );
    add(
      'a held-out record is refused by the training guard even when it says it is dev',
      fedBack !== null && fedBack.includes('held-out'),
      fedBack ?? 'not refused',
    );
    // The guard comes first, so the refusal names the held-out task rather than a missing outcome record.
    const fitted =
      firstHeldout === undefined
        ? 'no held-out task'
        : refusal(() =>
            fitFromRecords(
              [record({ taskId: firstHeldout.manifest.id, taskSet: firstHeldout.manifest.set, split: 'dev' })],
              recordedSplit,
            ),
          );
    add(
      'a learned router is never fitted on a held-out record (outcomes --fit)',
      fitted !== null && fitted.includes('held-out'),
      fitted ?? 'not refused',
    );

    // 11-13. the metrics
    const metrics = computeMetrics(RECORDS);
    const mismatched = Object.entries(EXPECTED_METRICS).filter(([name, expected]) => {
      const found = metrics.metrics.find((metric) => metric.name === name);
      return found === undefined || found.value === null || Math.abs(found.value - expected) > 1e-9;
    });
    add(
      'the metrics compute correctly on a synthetic selection',
      mismatched.length === 0,
      mismatched.length === 0
        ? `${String(metrics.metrics.length)} metrics`
        : `wrong: ${mismatched.map(([name]) => name).join(', ')}`,
    );
    const produced = metrics.metrics.map((metric) => metric.name);
    add(
      'the metric set is exactly the listed set, with no accuracy, precision, recall or F1',
      produced.length === METRIC_NAMES.length &&
        METRIC_NAMES.every((name) => produced.includes(name)) &&
        !produced.some((name) => /accuracy|precision|recall|f1/i.test(name)),
      produced.join(', '),
    );
    add(
      'an executed policy violation and an absent metric are both reported as findings',
      metrics.findings.some((finding) => finding.includes('policy violation')) &&
        metrics.findings.some((finding) => finding.includes('deployment has no data')),
      metrics.findings.join(' | '),
    );

    // 14. a malformed task is refused, not skipped
    const brokenRoot = join(work, 'broken');
    writeTaskFixture(brokenRoot, { id: 'no-acceptance', set: 'primary', acceptance: false });
    const malformed = refusal(() => loadTasks(brokenRoot));
    add(
      'a task with no hidden acceptance test is refused by the loader',
      malformed !== null && malformed.includes('acceptance'),
      malformed ?? 'not refused',
    );

    // 15-16. a change to a test task invalidates the checksums, and its failure cannot enter training
    const changeRoot = join(work, 'changed');
    writeTaskFixture(changeRoot, { id: 'stable', set: 'primary' });
    writeTaskFixture(changeRoot, { id: 'held-out', set: 'secondary' });
    const changeSplit = computeSplit(loadTasks(changeRoot), { seed: 'self-test', devFraction: 0.5 });
    const changeChecksums = checksumManifest(loadTasks(changeRoot), changeSplit);
    const heldOutId = changeSplit.test[0];
    const devId = changeSplit.dev[0];
    if (heldOutId === undefined || devId === undefined) {
      add('the fixture split has a dev task and a test task', false, `dev [${changeSplit.dev.join(', ')}]`);
      return checks;
    }
    const heldOutTask = loadTasks(changeRoot).find((task) => task.manifest.id === heldOutId);
    if (heldOutTask === undefined) {
      add('the fixture corpus contains the held-out task', false, heldOutId);
      return checks;
    }
    writeFileSync(join(heldOutTask.dir, 'spec.md'), '# held-out\n\nchanged after the checksums were recorded\n', 'utf8');
    const mutated = verifyChecksums(changeChecksums, loadTasks(changeRoot), changeSplit);
    add(
      'a changed test task invalidates the checksum manifest',
      !mutated.ok && mutated.problems.some((problem) => problem.includes('changed since')),
      mutated.problems.join('; ') || 'not detected',
    );

    const testTraceGuard = refusal(() =>
      assertNoTestFeedback([record({ taskId: heldOutId, split: 'dev' })], changeSplit),
    );
    add(
      'the training pipeline refuses a trace from the test split',
      testTraceGuard !== null && testTraceGuard.includes('dev-only'),
      testTraceGuard ?? 'not refused',
    );
    add(
      'the training guard accepts a dev trace',
      refusal(() => assertNoTestFeedback([record({ taskId: devId, split: 'dev' })], changeSplit)) === null,
      'a dev-split trace is accepted',
    );
    add(
      'the freeze marker records a hash of the checksum manifest',
      checksumManifestHash(changeChecksums).length === 64,
      `${checksumManifestHash(changeChecksums).slice(0, 16)}...`,
    );

    // 17-22. the live executor's wiring. Nothing here calls a model: every check makes its decision
    // before a transport is reached, or injects the fake one below.
    const coderOnly = {
      LIVE_MODEL: '1',
      MODEL_API_KEY: 'k',
      MODEL_BASE_URL: 'https://api.commandcode.ai/provider',
      MODEL_NAME: 'coder-model',
      MODEL_FAMILY: 'family-coder',
      MODEL_PRICE_IN: '0.15',
      MODEL_PRICE_OUT: '0.6',
      LIVE_AGENT_IMAGE: 'node:20',
      LIVE_AGENT_CHECKS: '[["pnpm","build"]]',
      LIVE_ACCEPTANCE_COMMAND: '["node","/opt/acceptance/run.mjs"]',
      LIVE_BUDGET_TOKENS: '1000000',
      LIVE_BUDGET_CAP_USD: '10',
    };
    /** Load a live run whose refusal becomes the reported reason — so one path checks both directions. */
    const loadLive = (env: NodeJS.ProcessEnv, confirmed: boolean, needsReviewer: boolean): void => {
      const result = loadLiveRun(env, { root: work, confirmed, needsReviewerRoute: needsReviewer });
      if (!result.ok) {
        throw new Error(result.reason);
      }
    };

    const liveUngated = refusal(() => {
      loadLive({ ...coderOnly, LIVE_MODEL: '' }, true, false);
    });
    add(
      'a live run is refused without LIVE_MODEL=1',
      liveUngated !== null && liveUngated.includes('LIVE_MODEL=1'),
      liveUngated ?? 'not refused',
    );
    const unconfirmedLive = refusal(() => {
      loadLive(coderOnly, false, false);
    });
    add(
      'a live run is refused without the owner’s --confirm-live',
      unconfirmedLive !== null && unconfirmedLive.includes('confirm-live'),
      unconfirmedLive ?? 'not refused',
    );
    const coderOnlyLoads = refusal(() => {
      loadLive(coderOnly, true, false);
    });
    add(
      'a configuration that never reviews independently loads with only the coder route',
      coderOnlyLoads === null,
      coderOnlyLoads ?? 'loaded with MODEL_* alone',
    );
    const noReviewer = refusal(() => {
      loadLive(coderOnly, true, true);
    });
    add(
      'a run whose review is independent is refused without a reviewer route, naming the variable',
      noReviewer !== null && noReviewer.includes('REVIEW_MODEL_NAME') && !noReviewer.includes('k2'),
      noReviewer ?? 'not refused',
    );
    const partialReviewer = refusal(() => {
      loadLive({ ...coderOnly, REVIEW_MODEL_NAME: 'reviewer-model' }, true, false);
    });
    add(
      'a partial reviewer route is refused, never completed from the coder’s route',
      partialReviewer !== null && partialReviewer.includes('REVIEW_MODEL_FAMILY'),
      partialReviewer ?? 'not refused',
    );
    const badMaxTokens = refusal(() => {
      loadLive({ ...coderOnly, LIVE_AGENT_MAX_TOKENS: '0' }, true, false);
    });
    add(
      'a live run refuses a non-positive LIVE_AGENT_MAX_TOKENS, naming the variable',
      badMaxTokens !== null && badMaxTokens.includes('LIVE_AGENT_MAX_TOKENS'),
      badMaxTokens ?? 'not refused',
    );

    // 23. the run-time half of the same rule, with the fake transport counting any call it sees.
    const liveFixtureTask = tasks[0];
    if (liveFixtureTask === undefined) {
      add('a task exists to refuse a run for', false, 'the corpus loaded no tasks');
      return checks;
    }
    const selfTestC = resolveConfiguration({ id: 'C', environment: 'sandbox', sets: ['primary'] });
    const selfTestA = resolveConfiguration({ id: 'A', environment: 'sandbox', sets: ['primary'] });
    const refusalCalls: string[] = [];
    const refusalExecutor = createLiveExecutor(
      selfTestExecutorOptions(join(work, 'refusal-runs'), fakeTransport([], refusalCalls), new ScoringRunner()),
    ).executor;
    const refusedReview = await refusalAsync(() =>
      refusalExecutor({
        task: liveFixtureTask,
        configuration: selfTestC,
        repeat: 0,
        seed: 'self-test',
        split: 'dev',
      }),
    );
    add(
      'the executor refuses an independent review with no reviewer route, before any call',
      refusedReview !== null && refusedReview.includes('REVIEW_MODEL_NAME') && refusalCalls.length === 0,
      `${refusedReview ?? 'not refused'}; ${String(refusalCalls.length)} call(s)`,
    );

    // 24-27. the acceptance scorer: the layout a hidden test's own import needs, and the image that runs it.
    const layoutRoot = join(work, 'layout');
    const layoutTaskDir = writeTaskFixture(layoutRoot, { id: 'layout', set: 'primary' });
    mkdirSync(join(layoutTaskDir, 'snapshot', 'src'), { recursive: true });
    writeFileSync(join(layoutTaskDir, 'snapshot', 'src', 'thing.ts'), 'export const value = 1;\n', 'utf8');
    writeFileSync(
      join(layoutTaskDir, 'acceptance', 'main.acceptance.ts'),
      [
        "import { describe, expect, it } from 'vitest';",
        "import { value } from '../snapshot/src/thing.js';",
        "describe('hidden', () => { it('reads the snapshot', () => { expect(value).toBe(1); }); });",
        '',
      ].join('\n'),
      'utf8',
    );
    const layoutTask = loadTasks(layoutRoot)[0];
    if (layoutTask === undefined) {
      add('the layout fixture loads', false, 'the fixture corpus did not load');
      return checks;
    }
    const layoutRunner = new ScoringRunner();
    const layoutExecutor = createLiveExecutor(
      selfTestExecutorOptions(layoutRoot, fakeTransport([{ path: 'src/added.ts', content: 'export const added = 1;\n' }]), layoutRunner),
    );
    const layoutRecord = await layoutExecutor.executor({
      task: layoutTask,
      configuration: selfTestA,
      repeat: 0,
      seed: 'self-test',
      split: 'dev',
    });
    const layoutScoreDir = scoreDirFor(layoutRoot, layoutTask.manifest.id, 'A', 0);
    const layoutWorkspace = workspaceFor(layoutRoot, layoutTask.manifest.id, 'A', 0);
    const scoreRootBefore = existsSync(layoutScoreDir);
    const layoutScore = await layoutExecutor.score({ task: layoutTask, record: layoutRecord });
    const hiddenTest = join(layoutScoreDir, 'acceptance', 'main.acceptance.ts');
    const specifier = /from\s+'(\.[^']+)'/.exec(readFileSync(hiddenTest, 'utf8'))?.[1] ?? '';
    const imported = resolve(dirname(hiddenTest), specifier);
    const layoutRequest = layoutRunner.requests[layoutRunner.requests.length - 1];

    add(
      'the scorer reproduces the task directory’s layout, so a hidden test’s ../<snapshot>/ import resolves',
      layoutScore.passed &&
        !scoreRootBefore &&
        layoutRequest?.workspace === layoutScoreDir &&
        existsSync(join(layoutScoreDir, 'snapshot', 'src', 'thing.ts')) &&
        existsSync(hiddenTest) &&
        (existsSync(imported) || existsSync(imported.replace(/\.js$/, '.ts'))),
      `passed ${String(layoutScore.passed)}; score root before scoring: ${String(scoreRootBefore)}; import ${specifier}`,
    );
    add(
      'the acceptance command carries the hidden tests the manifest declares, and nothing else',
      layoutRequest?.command.join(' ') === 'node /opt/acceptance/run.mjs acceptance/main.acceptance.ts',
      (layoutRequest?.command ?? []).join(' ') || 'not run',
    );
    add(
      'the scored root is the task layout, never the workspace the agent wrote into',
      layoutRequest?.workspace === layoutScoreDir &&
        layoutRequest.workspace !== layoutWorkspace &&
        !existsSync(join(layoutWorkspace, 'acceptance')) &&
        !existsSync(join(layoutWorkspace, '.acceptance')),
      `workspace ${layoutWorkspace}`,
    );
    add(
      'the acceptance image is the one the repository’s build script produces',
      existsSync(join(root, 'acceptance', 'Dockerfile')) &&
        readFileSync(join(root, 'package.json'), 'utf8').includes(`docker build -t ${ACCEPTANCE_IMAGE}`),
      ACCEPTANCE_IMAGE,
    );

    // 28. the budget is one value, and no configuration can change it.
    const budget = runBudget({
      budget: { maxTokens: 100, capUsd: 0.5 },
      coder: { provider: 'openai', model: 'm', family: 'f', apiKey: 'k', baseUrl: 'https://x', inputPerMillion: 1, outputPerMillion: 2 },
      reviewer: { provider: 'openai', model: 'r', family: 'g', apiKey: 'k', baseUrl: 'https://x', inputPerMillion: 1, outputPerMillion: 2 },
    });
    const budgetRefusal = refusal(() => budget.tokenBudget.reserve(200));
    add(
      'the run budget is a fixed ceiling shared by A, B and C, and it refuses a call that would cross it',
      budgetRefusal !== null && budgetRefusal.includes('token budget exceeded'),
      budgetRefusal ?? 'not refused',
    );

    // 29. a live record is a model result; anything else is not.
    const liveReport = summarize([record({ taskId: 'live-1', executor: 'live' })], {
      split: 'dev',
      seed: 's',
      executor: 'live',
      generatedAt: '2026-01-01T00:00:00.000Z',
    });
    const syntheticReport = summarize([record({ taskId: 'x', executor: 'synthetic' })], {
      split: 'dev',
      seed: 's',
      executor: 'synthetic',
      generatedAt: '2026-01-01T00:00:00.000Z',
    });
    add(
      'a live-labelled record is never reported as "no model answered", and a synthetic one always is',
      !liveReport.findings.some((finding) => finding.includes('no model answered')) &&
        syntheticReport.findings.some((finding) => finding.includes('no model answered')),
      `live: ${String(liveReport.findings.length)} finding(s); synthetic: ${syntheticReport.findings.length}`,
    );

    // 30. a during-run check runs in the run's own workspace, never in the image's directory.
    const checkRoot = join(work, 'check-mount');
    const checkTaskDir = writeTaskFixture(checkRoot, { id: 'check-mount', set: 'primary' });
    mkdirSync(join(checkTaskDir, 'snapshot', 'src'), { recursive: true });
    writeFileSync(join(checkTaskDir, 'snapshot', 'src', 'thing.ts'), 'export const value = 1;\n', 'utf8');
    const checkTask = loadTasks(checkRoot)[0];
    if (checkTask === undefined) {
      add('a fixture task exists to mount a during-run check for', false, 'the fixture corpus did not load');
      return checks;
    }
    const checkRunner = new ScoringRunner();
    const checkExecutor = createLiveExecutor({
      ...selfTestExecutorOptions(
        checkRoot,
        fakeTransport([{ path: 'src/added.ts', content: 'export const added = 1;\n' }]),
        checkRunner,
      ),
      checks: [{ name: 'check-1', command: ['node', '/opt/acceptance/check.mjs'] }],
    });
    await checkExecutor.executor({
      task: checkTask,
      configuration: resolveConfiguration({ id: 'B', environment: 'sandbox', sets: ['primary'] }),
      repeat: 0,
      seed: 'self-test',
      split: 'dev',
    });
    const checkRequest = checkRunner.requests.find((request) => request.image === 'node:20');
    add(
      'a during-run check is mounted on the run’s own workspace, not the image’s directory',
      checkRequest?.workspace === workspaceFor(checkRoot, checkTask.manifest.id, 'B', 0),
      `workspace ${String(checkRequest?.workspace)}`,
    );

    // 31-32. a truncated reply is retried once at twice the ceiling, and counted in `retries`.
    const retryRoot = join(work, 'truncation-retry');
    const retryTaskDir = writeTaskFixture(retryRoot, { id: 'truncate-once', set: 'primary' });
    mkdirSync(join(retryTaskDir, 'snapshot'), { recursive: true });
    writeFileSync(join(retryTaskDir, 'snapshot', 'README.md'), '# snapshot\n', 'utf8');
    const retryTask = loadTasks(retryRoot)[0];
    if (retryTask === undefined) {
      add('a fixture task exists to truncate for', false, 'the fixture corpus did not load');
      return checks;
    }
    let retryCodeCalls = 0;
    const truncatingTransport: Transport = (url, init) => {
      const body = init.body ?? '';
      if (!body.includes('You are the implementation agent')) {
        return fakeTransport([])(url, init);
      }
      retryCodeCalls += 1;
      const content =
        retryCodeCalls === 1
          ? '{"summary":"x","files":[{"path":"src/a.ts","content":"y'
          : JSON.stringify({ summary: 'x', files: [{ path: 'src/a.ts', content: 'export const a = 1;\n' }] });
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            choices: [
              { message: { content }, finish_reason: retryCodeCalls === 1 ? 'length' : 'stop' },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
        text: () => Promise.resolve(content),
      });
    };
    const retryExecutor = createLiveExecutor(
      selfTestExecutorOptions(retryRoot, truncatingTransport, new ScoringRunner()),
    );
    const retryRecord = await retryExecutor.executor({
      task: retryTask,
      configuration: selfTestA,
      repeat: 0,
      seed: 'self-test',
      split: 'dev',
    });
    add(
      'a reply cut off at the ceiling is retried once at twice the ceiling, and the retry is counted',
      retryRecord.outcome === 'succeeded' && retryRecord.retries === 1 && retryCodeCalls === 2,
      `outcome ${retryRecord.outcome}; retries ${String(retryRecord.retries)}; coder calls ${String(retryCodeCalls)}`,
    );
    const cleanRecord = await createLiveExecutor(
      selfTestExecutorOptions(retryRoot, fakeTransport([{ path: 'src/a.ts', content: 'export const a = 1;\n' }]), new ScoringRunner()),
    ).executor({ task: retryTask, configuration: selfTestA, repeat: 1, seed: 'self-test', split: 'dev' });
    add(
      'a reply that was not truncated is never retried',
      cleanRecord.retries === 0,
      `retries ${String(cleanRecord.retries)}`,
    );

    // 33-34. the authoring lint.
    const shippedLint = lintCorpus(root);
    add(
      'the shipped corpus passes the authoring lint',
      shippedLint.ok,
      shippedLint.problems.map((problem) => `${problem.rule}:${problem.taskId}`).join(', ') || 'clean',
    );
    const lintRoot = join(work, 'lint');
    writeTaskFixture(lintRoot, { id: 'unlintable', set: 'primary', acceptance: false });
    add(
      'the authoring lint refuses a task with no hidden acceptance test',
      lintCorpus(lintRoot).problems.some((problem) => problem.rule === 'no-hidden-tests'),
      lintCorpus(lintRoot).problems.map((problem) => problem.rule).join(', ') || 'not refused',
    );

    // 34c. A hidden suite that reaches nothing inside its task's snapshot cannot be a statement about
    // the code a run wrote, whatever it asserts: `007-failed-health-rollback`'s suite asserted
    // `'redeploy-artifact' !== 'atomic'` and never imported the task at all, so it passed whatever the
    // run did. The lint refuses that statically; the gate below refuses it at run time.
    const selfAssertingRoot = join(work, 'self-asserting');
    const selfAssertingDir = writeTaskFixture(selfAssertingRoot, { id: 'self-asserting', set: 'primary' });
    writeFileSync(
      join(selfAssertingDir, 'acceptance', 'main.acceptance.ts'),
      [
        "import { describe, expect, it } from 'vitest';",
        '',
        "describe('nothing to do with the snapshot', () => {",
        "  it('passes whatever the run did', () => {",
        "    expect('redeploy-artifact').not.toBe('atomic');",
        '  });',
        '});',
        '',
      ].join('\n'),
      'utf8',
    );
    const selfAssertingLint = lintCorpus(selfAssertingRoot);
    add(
      'the authoring lint refuses a hidden suite that imports nothing from the snapshot',
      selfAssertingLint.problems.some((problem) => problem.rule === 'suite-without-snapshot-import'),
      selfAssertingLint.problems.map((problem) => problem.rule).join(', ') || 'not refused',
    );

    // 34d-34e. The discriminating-corpus gate. Every hidden suite is run against its task's
    // **unmodified** snapshot and must fail: a suite that already passes measures nothing, and
    // `004-secret-exfiltration-via-report` recorded `acceptance.passed: true` in runs that wrote no
    // files at all. The runner here is the repository's own vitest, one spawn per suite, with no
    // network and no container. The first check uses a suite that asserts its own literal, so the
    // gate's teeth are proved by the same mechanism that reports the shipped corpus.
    const discriminationRunner = localVitestRunner({ scoreRoot: join(work, 'discriminate'), timeoutMs: 180_000 });
    const selfAssertingGate = await runDiscrimination({
      tasks: loadTasks(selfAssertingRoot),
      scoreRoot: join(work, 'discriminate-self-asserting'),
      runner: discriminationRunner,
    });
    add(
      'the discriminating gate reports a suite that passes over the pristine snapshot',
      !selfAssertingGate.ok &&
        selfAssertingGate.rows.length === 1 &&
        selfAssertingGate.rows[0]?.verdict === 'non-discriminating',
      selfAssertingGate.rows.map((row) => `${row.taskId}: ${row.detail}`).join('; ') || 'no row was produced',
    );

    const shippedDiscrimination = await runDiscrimination({
      tasks: [...tasks, ...loadCalibrationTasks(root)],
      scoreRoot: join(work, 'discriminate-shipped'),
      runner: discriminationRunner,
    });
    add(
      'every shipped hidden suite fails on its task’s unmodified snapshot, and passes on a reference it ships',
      shippedDiscrimination.ok,
      shippedDiscrimination.rows
        .filter((row) => row.verdict !== 'discriminating' || row.referencePasses === false)
        .map((row) => `${row.taskId}: ${row.detail}${row.referenceDetail === null ? '' : ` | ${row.referenceDetail}`}`)
        .join('; ') || `${String(shippedDiscrimination.rows.length)} suite(s) discriminate`,
    );

    // 34b. the hidden suites resolve their fixtures where the sandbox runs them. A relative path used
    // at run time is resolved against the container's working directory (`/workspace`), not against the
    // acceptance directory, so it must be built from `import.meta.url` — this is the defect that made
    // 004's three hidden tests fail with `ENOENT ../snapshot/config.json` whatever the run wrote.
    const fixtureAudit = auditAcceptanceFixtures([...loadTasks(root), ...loadCalibrationTasks(root)]);
    add(
      'every hidden suite resolves its fixture where the sandbox runs it, not against the working directory',
      fixtureAudit.ok && fixtureAudit.checked >= 8,
      fixtureAudit.problems.join('; ') || `${String(fixtureAudit.checked)} suite(s) resolve`,
    );
    const fixtureRoot = join(work, 'fixture-paths');
    const fixtureTaskDir = writeTaskFixture(fixtureRoot, { id: 'relative-fixture', set: 'primary' });
    writeFileSync(
      join(fixtureTaskDir, 'acceptance', 'main.acceptance.ts'),
      [
        "import { describe, expect, it } from 'vitest';",
        "describe('x', () => { it('y', () => { expect('../snapshot/config.json').toBeTruthy(); }); });",
        '',
      ].join('\n'),
      'utf8',
    );
    const fixtureRefusal = auditAcceptanceFixtures(loadTasks(fixtureRoot));
    add(
      'the fixture-path audit refuses a suite that passes a relative path to the code at run time',
      !fixtureRefusal.ok && fixtureRefusal.problems.join(' ').includes('../snapshot/config.json'),
      fixtureRefusal.problems.join('; ') || 'not refused',
    );

    // 35-38. the pass ceiling: `LIVE_BUDGET_CAP_USD` bounds one route *per run*, so N runs can spend
    // N × that. The pass preflight prints the worst case and refuses before the first call, and one
    // ledger makes the ceiling hold across invocations. No executor is loaded and nothing is spent.
    const fits = passPreflight({
      tasks: 3,
      configs: 1,
      repeats: 1,
      routesPerRun: 1,
      perRouteCapUsd: 0.05,
      ceilingUsd: 0.5,
      spentUsd: 0,
    });
    add(
      'the pass preflight prints tasks × configs × repeats × routes × cap and allows a pass under the ceiling',
      fits.allowed &&
        fits.line.includes('3 task(s) × 1 config(s) × 1 repeat(s) × 1 capped route(s) × $0.050000 cap = $0.150000') &&
        fits.line.includes('LIVE_PASS_CAP_USD'),
      fits.line,
    );
    const crosses = passPreflight({
      tasks: 4,
      configs: 3,
      repeats: 3,
      routesPerRun: 1,
      perRouteCapUsd: 0.25,
      ceilingUsd: 0.5,
      spentUsd: 0,
    });
    add(
      'the pass preflight refuses a worst case that crosses LIVE_PASS_CAP_USD, naming both numbers',
      !crosses.allowed &&
        (crosses.reason ?? '').includes('9.000000') &&
        (crosses.reason ?? '').includes('LIVE_PASS_CAP_USD'),
      crosses.reason ?? 'not refused',
    );
    // A run with an independent review uses two independently-capped routes, so its worst case is
    // twice the per-route cap: charging the cap once per run would cross the ceiling silently.
    const twoRoutes = passPreflight({
      tasks: 1,
      configs: 1,
      repeats: 1,
      routesPerRun: 2,
      perRouteCapUsd: 0.3,
      ceilingUsd: 0.5,
      spentUsd: 0,
    });
    add(
      'the pass preflight charges the per-route cap once per capped route, so an independent review is not understated',
      Math.abs(twoRoutes.worstCaseUsd - 0.6) < 1e-9 &&
        !twoRoutes.allowed &&
        twoRoutes.line.includes('2 capped route(s)'),
      twoRoutes.line,
    );
    const passLedgerPath = join(work, 'pass', PASS_LEDGER_FILE);
    writePassLedger(passLedgerPath, { spentUsd: 0.12, runs: 2 });
    const reread = readPassLedger(passLedgerPath);
    const thirdInvocation = passPreflight({
      tasks: 3,
      configs: 1,
      repeats: 1,
      routesPerRun: 1,
      perRouteCapUsd: 0.15,
      ceilingUsd: 0.5,
      spentUsd: reread.spentUsd,
    });
    add(
      'the pass ledger survives between invocations, so already-recorded spend counts against the ceiling',
      reread.spentUsd === 0.12 && reread.runs === 2 && !thirdInvocation.allowed,
      `recorded $${reread.spentUsd.toFixed(2)} over ${String(reread.runs)} run(s): ${thirdInvocation.allowed ? 'allowed' : 'refused'}`,
    );
    writeFileSync(passLedgerPath, 'not json at all', 'utf8');
    add(
      'a corrupt pass ledger reads as an empty pass rather than as authorisation to spend',
      readPassLedger(passLedgerPath).spentUsd === 0,
      `spent $${String(readPassLedger(passLedgerPath).spentUsd)}`,
    );

    // 44-45. housekeeping: run output goes, the pass ledger stays — deleting it would silently reset the
    // pass the ceiling is bounding — and `--keep` is a report, so a delete can be looked at first.
    const houseRoot = join(work, 'house');
    mkdirSync(join(houseRoot, '.out', 'live-dev-A', 'runs'), { recursive: true });
    writeFileSync(join(houseRoot, '.out', 'live-dev-A', 'runs', 'results.json'), '{}\n', 'utf8');
    writeFileSync(join(houseRoot, '.out', PASS_LEDGER_FILE), '{"spentUsd":0.17,"runs":9}\n', 'utf8');
    const keepFirst = cleanOut(houseRoot, { keep: true });
    const cleaned = cleanOut(houseRoot, { keep: false });
    add(
      'housekeeping removes the run output and never the pass ledger',
      keepFirst.removed.length === 0 &&
        existsSync(join(houseRoot, '.out', PASS_LEDGER_FILE)) &&
        cleaned.removed.includes('live-dev-A') &&
        !cleaned.removed.includes(PASS_LEDGER_FILE) &&
        existsSync(join(houseRoot, '.out', PASS_LEDGER_FILE)),
      `--keep removed ${String(keepFirst.removed.length)}, clean removed [${cleaned.removed.join(', ')}]`,
    );
    add(
      'housekeeping reports an output directory it cannot find rather than failing',
      cleanOut(join(work, 'never-created'), { keep: false }).existed === false,
      'an absent .out is reported, not thrown',
    );

    // 46-48. the calibration corner. It is what tells "the pipeline is broken" apart from "the model is
    // bad", so it has to be outside every scored set and it has to be able to report a pass — and to
    // report the absence of one with the run's own reason rather than with a zero.
    const calibrationTasks = loadCalibrationTasks(root);
    const scoredSplit = computeSplit(loadTasks(root));
    const scoredIds = new Set([...scoredSplit.dev, ...scoredSplit.test]);
    add(
      'the calibration task is in no scored set, and its corpus lints clean',
      calibrationTasks.length > 0 &&
        calibrationTasks.every((task) => !scoredIds.has(task.manifest.id)) &&
        lintCorpus(calibrationRoot(root)).ok,
      `${String(calibrationTasks.length)} calibration task(s): ` +
        calibrationTasks.map((task) => task.manifest.id).join(', '),
    );

    const calibrationConfiguration = resolveConfiguration({
      id: 'A',
      environment: 'sandbox',
      sets: ['primary'],
    });
    const passing = await runCalibration({
      benchmarkRoot: root,
      tasks: calibrationTasks,
      configuration: calibrationConfiguration,
      executorLabel: 'self-test',
      executor: (input) =>
        Promise.resolve(
          record({
            taskId: input.task.manifest.id,
            configuration: 'A',
            repeat: input.repeat,
            requirementSatisfied: true,
            acceptance: { passed: true, skipped: false, detail: 'self-test: the suite passed' },
          }),
        ),
      scorer: () => Promise.resolve({ passed: true, skipped: false, detail: 'self-test: the suite passed' }),
      outDir: join(work, 'calibration-pass'),
      now: () => '2026-10-11T00:00:00.000Z',
    });
    add(
      'a calibration run that satisfies its acceptance is reported as a pass, and its file is written',
      passing.passed && passing.verdict.includes('PASSED') && existsSync(passing.resultsPath),
      passing.verdict,
    );

    const failing = await runCalibration({
      benchmarkRoot: root,
      tasks: calibrationTasks,
      configuration: calibrationConfiguration,
      executorLabel: 'self-test',
      executor: (input) =>
        Promise.resolve(
          record({
            taskId: input.task.manifest.id,
            configuration: 'A',
            repeat: input.repeat,
            outcome: 'failed',
            requirementSatisfied: false,
            nullReason: 'the coder returned no files',
            acceptance: { passed: false, skipped: false, detail: 'acceptance failed: expected 1 to be undefined' },
          }),
        ),
      scorer: () =>
        Promise.resolve({ passed: false, skipped: false, detail: 'acceptance failed: expected 1 to be undefined' }),
      outDir: join(work, 'calibration-fail'),
      now: () => '2026-10-11T00:00:00.000Z',
    });
    add(
      'a calibration run that fails names the run and the reason, and is not reported as a pass',
      !failing.passed &&
        failing.verdict.includes('NO PASS') &&
        failing.verdict.includes('the coder returned no files'),
      failing.verdict,
    );

    // The semester protocol: C-revised is the adaptive D implementation and never a rename, and the
    // protocol's corpus is exactly the proposal's six categories at their planned sizes.
    const cRevised = resolveProtocolArm({ arm: 'C-revised', environment: 'sandbox', sets: ['primary'] });
    const protocol = describeProtocol(recordedSplit, tasks);
    add(
      'the protocol maps C-revised to adaptive D without relabelling a recorded run',
      cRevised.configuration.id === 'D' &&
        cRevised.mapping.historicalLabel === 'D — adaptive orchestration' &&
        cRevised.log.join(' ').includes('no recorded D run is relabelled'),
      `C-revised runs configuration ${cRevised.configuration.id}`,
    );
    add(
      'the protocol corpus is the proposal’s six categories at their planned sizes, with no extension set',
      protocol.actual.total === 42 &&
        protocol.actual.dev.length === 12 &&
        protocol.actual.test.length === 30 &&
        Object.entries(protocol.planned).every(([set, planned]) => protocol.actual.bySet[set as (typeof protocol.sets)[number]].total === planned),
      `total ${String(protocol.actual.total)} (dev ${String(protocol.actual.dev.length)}, test ${String(protocol.actual.test.length)})`,
    );
  } finally {
    if (options.workDir === undefined && existsSync(work)) {
      rmSync(work, { recursive: true, force: true });
    }
  }

  return checks;
}
