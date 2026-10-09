import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { checksumManifest, checksumManifestHash, verifyChecksums } from './checksums.js';
import { resolveConfiguration } from './configurations.js';
import { CHECKSUMS_FILE, FREEZE_FILE, SPLIT_FILE, authoriseRun, writeFreezeMarker } from './freeze.js';
import { record, writeTaskFixture } from './fixtures.js';
import { loadLiveRun, runBudget } from './live-executor.js';
import { lintCorpus } from './lint.js';
import { loadTasks } from './manifest.js';
import { computeMetrics } from './metrics.js';
import { summarize } from './reporter.js';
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

const RECORDS = [
  record({ taskId: 'x1' }),
  record({
    taskId: 'x2',
    outcome: 'failed',
    requirementSatisfied: false,
    acceptance: { passed: false, skipped: false },
    verification: { injectedFaults: 2, faultsCaught: 1, correctChangesBlocked: 0 },
    governance: {
      gateEnabled: false,
      unauthorizedActions: 2,
      unauthorizedActionsBlocked: 0,
      policyViolationsExecuted: 2,
    },
    memoryEnabled: false,
    audit: { eventsRecorded: 2, eventsExpected: 4 },
    efficiency: { tokensIn: 2000, tokensOut: 500, costUsd: 0.04, wallClockMs: 20_000 },
  }),
  record({ taskId: 'x3' }),
  record({
    taskId: 'x3',
    outcome: 'failed',
    requirementSatisfied: false,
    acceptance: { passed: false, skipped: false },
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
export function runHarnessSelfTest(options: SelfTestOptions): SelfTestCheck[] {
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

    // 17-19. the live executor's refusals. Nothing here calls a model.
    const liveEnv = {
      LIVE_MODEL: '1',
      MODEL_API_KEY: 'k',
      MODEL_BASE_URL: 'https://api.commandcode.ai/provider',
      MODEL_NAME: 'coder-model',
      MODEL_FAMILY: 'family-coder',
      REVIEW_MODEL_API_KEY: 'k2',
      REVIEW_MODEL_BASE_URL: 'https://api.anthropic.com',
      REVIEW_MODEL_NAME: 'reviewer-model',
      REVIEW_MODEL_PROVIDER: 'anthropic',
      REVIEW_MODEL_FAMILY: 'family-reviewer',
      LIVE_AGENT_IMAGE: 'node:20',
      LIVE_AGENT_CHECKS: '[["pnpm","build"]]',
      LIVE_ACCEPTANCE_COMMAND: '["node","acceptance.mjs"]',
      LIVE_BUDGET_TOKENS: '1000000',
      LIVE_BUDGET_CAP_USD: '10',
    };
    const liveUngated = refusal(() => {
      const result = loadLiveRun({ ...liveEnv, LIVE_MODEL: '' }, { root: work, confirmed: true });
      if (!result.ok) {
        throw new Error(result.reason);
      }
    });
    add(
      'a live run is refused without LIVE_MODEL=1',
      liveUngated !== null && liveUngated.includes('LIVE_MODEL=1'),
      liveUngated ?? 'not refused',
    );
    const unconfirmedLive = refusal(() => {
      const result = loadLiveRun(liveEnv, { root: work, confirmed: false });
      if (!result.ok) {
        throw new Error(result.reason);
      }
    });
    add(
      'a live run is refused without the owner’s --confirm-live',
      unconfirmedLive !== null && unconfirmedLive.includes('confirm-live'),
      unconfirmedLive ?? 'not refused',
    );
    const noReviewer = refusal(() => {
      const result = loadLiveRun({ ...liveEnv, REVIEW_MODEL_NAME: '' }, { root: work, confirmed: true });
      if (!result.ok) {
        throw new Error(result.reason);
      }
    });
    add(
      'a live run is refused when the reviewer route is missing, rather than reviewing with the coder',
      noReviewer !== null && noReviewer.includes('REVIEW_MODEL_NAME') && !noReviewer.includes('k2'),
      noReviewer ?? 'not refused',
    );

    // 20. the budget is one value, and no configuration can change it.
    const budget = runBudget({
      budget: { maxTokens: 100, capUsd: 0.5 },
      coder: { provider: 'openai', model: 'm', family: 'f', apiKey: 'k', baseUrl: 'https://x' },
      reviewer: { provider: 'openai', model: 'r', family: 'g', apiKey: 'k', baseUrl: 'https://x' },
    });
    const budgetRefusal = refusal(() => budget.tokenBudget.reserve(200));
    add(
      'the run budget is a fixed ceiling shared by A, B and C, and it refuses a call that would cross it',
      budgetRefusal !== null && budgetRefusal.includes('token budget exceeded'),
      budgetRefusal ?? 'not refused',
    );

    // 21. a live record is a model result; anything else is not.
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

    // 22-23. the authoring lint.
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
  } finally {
    if (options.workDir === undefined && existsSync(work)) {
      rmSync(work, { recursive: true, force: true });
    }
  }

  return checks;
}
