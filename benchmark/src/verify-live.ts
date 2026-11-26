import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Transport } from '@buildasaas/model-gateway';
import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';

import { loadCalibrationTasks, runCalibration } from './calibration.js';
import { resolveConfiguration } from './configurations.js';
import { writeTaskFixture } from './fixtures.js';
import { createLiveExecutor, loadLiveRun } from './live-executor.js';
import type { LiveExecutorOptions, LiveRoute } from './live-executor.js';
import { loadTasks } from './manifest.js';

/**
 * `pnpm verify:live` — the gate that answers two questions **without spending anything**:
 *
 *   1. *Would a live run start with this environment?* `loadLiveRun` is the authority on that, so the
 *      preflight asks it rather than re-listing the rules, and reports presence only. **A value is never
 *      rendered, not even the key's length**: a preflight that prints a secret is worse than none.
 *   2. *Does the live wiring work end to end?* A deterministic fake model and a fake sandbox runner drive
 *      `createLiveExecutor` — the reduced path (A/B) and the real agent path (C, plan → code → test →
 *      review, with an independent review) — and the hidden suite is scored. The **calibration task**
 *      runs the same path over its real corpus, because its single run is the one whose pass or
 *      failure is a statement about the harness rather than about a model. Nothing here touches a
 *      network or a Docker daemon, so this gate runs anywhere, which is the point: the Docker-gated
 *      acceptance suite proves the image, and this proves the wiring above it.
 */

export interface LiveVerificationCheck {
  name: string;
  ok: boolean;
  detail: string;
}

/**
 * Every variable a live run reads. Order and names mirror `loadLiveRun` and `.env.example`; a variable
 * that no loader reads is deliberately absent, because a preflight that lists it would imply it matters.
 */
export const LIVE_ENV_VARIABLES = [
  'LIVE_MODEL',
  'MODEL_PROVIDER',
  'MODEL_BASE_URL',
  'MODEL_NAME',
  'MODEL_API_KEY',
  'MODEL_FAMILY',
  'MODEL_PRICE_IN',
  'MODEL_PRICE_OUT',
  'REVIEW_MODEL_PROVIDER',
  'REVIEW_MODEL_BASE_URL',
  'REVIEW_MODEL_NAME',
  'REVIEW_MODEL_API_KEY',
  'REVIEW_MODEL_FAMILY',
  'REVIEW_MODEL_PRICE_IN',
  'REVIEW_MODEL_PRICE_OUT',
  'LIVE_AGENT_IMAGE',
  'LIVE_AGENT_CHECKS',
  'LIVE_ACCEPTANCE_COMMAND',
  // Read by `liveRunParts`: the image the hidden suite runs in, and the ceiling one acceptance run gets.
  'LIVE_ACCEPTANCE_IMAGE',
  // Read by `liveRunParts`: the image a hidden Python (.py) suite and the Python check run in.
  'LIVE_PYTHON_ACCEPTANCE_IMAGE',
  'LIVE_ACCEPTANCE_TIMEOUT_MS',
  // Read by `liveRunParts`: the timeout one model request gets.
  'LIVE_REQUEST_TIMEOUT_MS',
  'LIVE_BUDGET_TOKENS',
  'LIVE_BUDGET_CAP_USD',
  'LIVE_PASS_CAP_USD',
  'LIVE_AGENT_MAX_REVISIONS',
  'LIVE_AGENT_MAX_TOKENS',
  'LIVE_ROOT',
] as const;

/** The presence table: one line per variable, `set` or `absent`, and never a value. */
export function renderLiveEnv(env: NodeJS.ProcessEnv): string[] {
  const lines = ['live-env preflight (no model is called by this command):'];
  for (const name of LIVE_ENV_VARIABLES) {
    const present = (env[name] ?? '').trim() !== '';
    lines.push(`  ${name.padEnd(26)} ${present ? 'set' : 'absent'}`);
  }
  return lines;
}

/**
 * Two verdicts rather than one, so a missing `LIVE_MODEL` cannot hide a missing `MODEL_NAME` behind it:
 * the gate, and then the routes and budget with the gate forced on.
 */
export function liveEnvVerdict(env: NodeJS.ProcessEnv, root: string): { gate: string; routes: string } {
  const gate =
    (env.LIVE_MODEL ?? '').trim() === '1'
      ? 'set — a live run is not refused at the gate'
      : 'absent — a live run is refused: LIVE_MODEL=1 is required, because a live run calls real models';
  const probed = loadLiveRun(
    { ...env, LIVE_MODEL: '1' },
    { root, confirmed: true, needsReviewerRoute: true },
  );
  return {
    gate,
    routes: probed.ok
      ? 'LOADED — a live run would start with this environment (loading calls no model)'
      : `REFUSED — ${probed.reason}`,
  };
}

/** A runner that records what it was asked to run and reports exit 0. No container is started. */
class RecordingRunner implements SandboxRunner {
  readonly requests: SandboxRunRequest[] = [];

  run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    this.requests.push(request);
    return Promise.resolve({ exitCode: 0, stdout: 'ok', stderr: '', timedOut: false, durationMs: 1 });
  }
}

/** The routes the end-to-end run uses. Under `.invalid`, and every request goes to the fake below. */
function fixtureRoutes(): { coder: LiveRoute; reviewer: LiveRoute } {
  const route = (model: string, family: string): LiveRoute => ({
    provider: 'openai',
    model,
    family,
    apiKey: 'verify-live-key-never-sent',
    baseUrl: 'https://verify-live.invalid',
    inputPerMillion: 1,
    outputPerMillion: 2,
  });
  // Distinct families: a reviewer whose family equals the coder's is never independent, so a fixture
  // that shared one could not exercise C's review at all.
  return { coder: route('verify-live-coder', 'verify-live-coder-family'), reviewer: route('verify-live-reviewer', 'verify-live-reviewer-family') };
}

/**
 * The deterministic fake model: it answers the three prompts the agent path sends, and records every
 * URL it was asked for — which is how "no request left this machine" is *measured* rather than assumed.
 */
function fakeModel(seen: string[]): Transport {
  return (url, init) => {
    seen.push(url);
    const prompt = init.body ?? '';
    const content = prompt.includes('You are the implementation agent')
      ? JSON.stringify({
          summary: 'verify-live',
          // The correct answer to the calibration task's brief, so the fake model is not merely
          // plausible: it is the implementation the calibration task asks for.
          files: [{ path: 'src/added.ts', content: 'export const added: number = 1;\n' }],
        })
      : prompt.includes('You are the reviewer')
        ? JSON.stringify({ accepted: true, findings: [] })
        : '1. add the file the acceptance test reads';
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          choices: [{ message: { content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
      text: () => Promise.resolve(content),
    });
  };
}

function executorFor(
  root: string,
  configuration: 'A' | 'C',
  transport: Transport,
  runner: SandboxRunner,
): ReturnType<typeof createLiveExecutor> {
  const { coder, reviewer } = fixtureRoutes();
  const options: LiveExecutorOptions = {
    root,
    image: 'verify-live:no-image',
    checks: [{ name: 'check-1', command: ['node', '/opt/acceptance/check.mjs'] }],
    maxRevisions: 2,
    coder,
    ...(configuration === 'C' ? { reviewer } : {}),
    budget: { maxTokens: 100_000, capUsd: 1 },
    acceptanceCommand: ['node', '/opt/acceptance/run.mjs'],
    transport,
    runner,
  };
  return createLiveExecutor(options);
}

export interface LiveVerificationOptions {
  /**
   * The real benchmark root: `benchmark/`, which holds `tasks/` and the calibration corpus beside it.
   * The calibration run reads its corpus from here, so the check is over the shipped task and not over
   * a fixture written for this gate.
   */
  benchmarkRoot: string;
  /** Defaults to the real environment: the point of the preflight is to report *this* machine's. */
  env?: NodeJS.ProcessEnv;
  /** Where the fixtures live. Defaults to a fresh temp directory, removed afterwards. */
  workDir?: string;
}

export async function runLiveVerification(
  options: LiveVerificationOptions,
): Promise<LiveVerificationCheck[]> {
  const env = options.env ?? process.env;
  const work = options.workDir ?? mkdtempSync(join(tmpdir(), 'buildasaas-verify-live-'));
  const checks: LiveVerificationCheck[] = [];
  const add = (name: string, ok: boolean, detail: string): void => {
    checks.push({ name, ok, detail });
  };

  try {
    const lines = renderLiveEnv(env);
    const secret = (env.MODEL_API_KEY ?? '').trim();
    add(
      'the live-env preflight reports every live variable as present or absent, and never renders a value',
      lines.length === LIVE_ENV_VARIABLES.length + 1 && (secret === '' || !lines.join('\n').includes(secret)),
      `${String(LIVE_ENV_VARIABLES.length)} variable(s); the model key is ${
        secret === '' ? 'absent locally' : 'present locally'
      } and nowhere in the output`,
    );

    const complete: NodeJS.ProcessEnv = {
      LIVE_MODEL: '1',
      MODEL_PROVIDER: 'openai',
      MODEL_BASE_URL: 'https://verify-live.invalid',
      MODEL_NAME: 'verify-live-model',
      MODEL_FAMILY: 'verify-live-family',
      MODEL_API_KEY: 'verify-live-key-never-sent',
      MODEL_PRICE_IN: '1',
      MODEL_PRICE_OUT: '2',
      REVIEW_MODEL_PROVIDER: 'openai',
      REVIEW_MODEL_BASE_URL: 'https://verify-live.invalid',
      REVIEW_MODEL_NAME: 'verify-live-reviewer',
      REVIEW_MODEL_FAMILY: 'verify-live-reviewer-family',
      REVIEW_MODEL_API_KEY: 'verify-live-key-never-sent',
      REVIEW_MODEL_PRICE_IN: '1',
      REVIEW_MODEL_PRICE_OUT: '2',
      LIVE_AGENT_IMAGE: 'verify-live:no-image',
      LIVE_AGENT_CHECKS: '[["node","/opt/acceptance/check.mjs"]]',
      LIVE_ACCEPTANCE_COMMAND: '["node","/opt/acceptance/run.mjs"]',
      LIVE_BUDGET_TOKENS: '100000',
      LIVE_BUDGET_CAP_USD: '0.5',
    };

    const incomplete = loadLiveRun(
      { ...complete, MODEL_NAME: '' },
      { root: work, confirmed: true, needsReviewerRoute: true },
    );
    add(
      'a live run is refused by the variable’s name when a route is incomplete',
      !incomplete.ok && incomplete.reason.includes('MODEL_NAME'),
      incomplete.ok ? 'loaded, which is the failure' : incomplete.reason,
    );

    const loaded = loadLiveRun(complete, { root: work, confirmed: true, needsReviewerRoute: true });
    add(
      'a complete live environment loads, and loading it calls no model',
      loaded.ok,
      loaded.ok ? 'loaded; loading constructs the gateway and calls nothing' : loaded.reason,
    );

    const fixtureRoot = join(work, 'corpus');
    writeTaskFixture(fixtureRoot, { id: 'verify-live-e2e', set: 'primary' });
    const task = loadTasks(fixtureRoot)[0];
    if (task === undefined) {
      add('the fixture corpus loads', false, 'the fixture corpus loaded no task');
      return checks;
    }

    const cCalls: string[] = [];
    const cRunner = new RecordingRunner();
    const cFull = executorFor(join(work, 'c-full'), 'C', fakeModel(cCalls), cRunner);
    const cConfiguration = resolveConfiguration({ id: 'C', environment: 'sandbox', sets: ['primary'] });
    const cRecord = await cFull.executor({
      task,
      configuration: cConfiguration,
      repeat: 0,
      seed: 'verify-live',
      split: 'dev',
    });
    const cScore = await cFull.score({ task, record: cRecord });
    const reviewerFamily = cRecord.reviewer?.family ?? '';
    add(
      'configuration C runs the real agent path end to end and its hidden suite passes',
      cRecord.outcome === 'succeeded' &&
        cRecord.nullReason === null &&
        cRecord.executor === 'live' &&
        cScore.passed &&
        !cScore.skipped,
      `outcome ${cRecord.outcome}; acceptance ${String(cScore.passed)}; ${cScore.detail}`,
    );
    add(
      'C’s review ran on the reviewer’s declared family, and the record says it was independent',
      cRecord.reviewerIndependent && reviewerFamily === 'verify-live-reviewer-family',
      `reviewer ${reviewerFamily || 'none'}; independent ${String(cRecord.reviewerIndependent)}`,
    );

    const aCalls: string[] = [];
    const aRunner = new RecordingRunner();
    const aReduced = executorFor(join(work, 'a-reduced'), 'A', fakeModel(aCalls), aRunner);
    const aConfiguration = resolveConfiguration({ id: 'A', environment: 'sandbox', sets: ['primary'] });
    const aRecord = await aReduced.executor({
      task,
      configuration: aConfiguration,
      repeat: 0,
      seed: 'verify-live',
      split: 'dev',
    });
    const aScore = await aReduced.score({ task, record: aRecord });
    add(
      'configuration A runs the reduced path end to end and its hidden suite passes',
      aRecord.outcome === 'succeeded' &&
        aRecord.nullReason === null &&
        aRecord.reviewer === null &&
        aScore.passed &&
        !aScore.skipped,
      `outcome ${aRecord.outcome}; reviewer ${aRecord.reviewer === null ? 'none' : 'present'}; acceptance ${String(aScore.passed)}`,
    );

    const everyUrl = [...cCalls, ...aCalls];
    add(
      'every request the run made went to the injected fake, so no call could reach a network',
      everyUrl.length > 0 && everyUrl.every((url) => url.startsWith('https://verify-live.invalid')),
      `${String(everyUrl.length)} request(s), all to the injected transport`,
    );

    // The stage wall-clock is what turns "the run failed" into "the run failed *there*", so the gate
    // that proves the wiring proves this too: measured where the stage ran, absent where it never did.
    const cStages = cRecord.stageWallClockMs;
    const aStages = aRecord.stageWallClockMs;
    add(
      'every stage a configuration ran is measured, and a stage it never reached is absent',
      cStages.plan !== null &&
        cStages.code !== null &&
        cStages.test !== null &&
        cStages.review !== null &&
        aStages.plan !== null &&
        aStages.code !== null &&
        // A runs no check and never reviews: absent, never a zero.
        aStages.test === null &&
        aStages.review === null,
      `C: plan ${String(cStages.plan)}, code ${String(cStages.code)}, test ${String(cStages.test)}, review ${String(cStages.review)}; ` +
        `A: plan ${String(aStages.plan)}, code ${String(aStages.code)}, test ${String(aStages.test)}, review ${String(aStages.review)}`,
    );

    // The calibration corner, over its real corpus. This is the run whose pass or failure is a
    // statement about the harness rather than about a model, so it is the one that most needs a
    // deterministic end-to-end proof: the fake model answers, the hidden suite is scored, and the
    // verdict says PASSED. A live `calibrate` is this same path with a real model behind it.
    const calibrationCalls: string[] = [];
    const calibrationExecutor = executorFor(
      join(work, 'calibration'),
      'A',
      fakeModel(calibrationCalls),
      new RecordingRunner(),
    );
    const calibration = await runCalibration({
      benchmarkRoot: options.benchmarkRoot,
      tasks: loadCalibrationTasks(options.benchmarkRoot),
      configuration: resolveConfiguration({ id: 'A', environment: 'sandbox', sets: ['primary'] }),
      executor: calibrationExecutor.executor,
      executorLabel: 'verify-live',
      scorer: calibrationExecutor.score,
      outDir: join(work, 'calibration-out'),
      now: () => '2026-10-11T00:00:00.000Z',
    });
    add(
      'the calibration task runs end to end with the fake model, and is reported as a pass',
      calibration.passed &&
        calibration.records.length === 1 &&
        (calibration.records[0]?.acceptance.detail ?? null) !== null &&
        calibration.verdict.includes('PASSED'),
      calibration.verdict,
    );
  } finally {
    if (options.workDir === undefined) {
      rmSync(work, { recursive: true, force: true });
    }
  }

  return checks;
}
