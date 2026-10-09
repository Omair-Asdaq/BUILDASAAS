import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { routeKey } from '@buildasaas/model-gateway';
import type { HttpResponse, Transport } from '@buildasaas/model-gateway';
import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';
import { afterAll, describe, expect, it } from 'vitest';

import { resolveConfiguration } from './configurations.js';
import { CONFIGURATION_C, writeTaskFixture } from './fixtures.js';
import {
  LIVE_EXECUTOR,
  NoAcceptance,
  countingTransport,
  createLiveExecutor,
  loadLiveRun,
  runBudget,
  stagesFor,
  workspaceFor,
} from './live-executor.js';
import { loadTasks } from './manifest.js';
import { runSplit } from './runner.js';
import type { LiveRoute, LiveExecutorOptions, CallCounters } from './live-executor.js';
import type { ResolvedConfiguration, Task, TaskRunRecord } from './types.js';

const CANARY = 'CANARY-7f3a1c-never-in-a-prompt';

const dirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A task whose hidden acceptance file carries the canary. */
function corpus(acceptanceBody = `describe('hidden', () => { it('${CANARY}', () => {}); });\n`): {
  root: string;
  task: Task;
} {
  const root = tempDir('buildasaas-live-');
  const dir = writeTaskFixture(root, { id: 'live-1', set: 'primary', seed: true });
  writeFileSync(join(dir, 'acceptance', 'main.acceptance.ts'), acceptanceBody, 'utf8');
  const task = loadTasks(root)[0];
  if (task === undefined) {
    throw new Error('the fixture corpus did not load');
  }
  return { root, task };
}

interface Seen {
  url: string;
  body: string;
}

/**
 * A deterministic fake model. It answers by the instruction in the prompt, exactly as the agent path
 * expects, and records every request so a test can prove what the agent was — and was not — told.
 */
function fakeModel(seen: Seen[]): Transport {
  return (url, init) => {
    const body = init.body ?? '';
    seen.push({ url, body });
    const prompt = body;
    const content = prompt.includes('You are the reviewer')
      ? JSON.stringify({ accepted: true, findings: [] })
      : prompt.includes('You are the implementation agent')
        ? JSON.stringify({ summary: 'done', files: [{ path: 'src/a.ts', content: 'export const a = 1;\n' }] })
        : '1. implement it';
    return Promise.resolve(fakeResponse(content));
  };
}

function fakeResponse(content: string, status = 200): HttpResponse {
  // Both wire shapes, so the same fake answers the OpenAI-compatible and the Anthropic adapters.
  const body = {
    choices: [{ message: { content } }],
    content: [{ type: 'text', text: content }],
    usage: { prompt_tokens: 10, completion_tokens: 5, input_tokens: 10, output_tokens: 5 },
  };
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(content),
  };
}

class FakeRunner implements SandboxRunner {
  readonly requests: SandboxRunRequest[] = [];
  constructor(private readonly exitFor: (request: SandboxRunRequest) => number = () => 0) {}
  run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    this.requests.push(request);
    const exitCode = this.exitFor(request);
    return Promise.resolve({
      exitCode,
      stdout: exitCode === 0 ? 'ok' : '',
      stderr: exitCode === 0 ? '' : 'failed',
      timedOut: false,
      durationMs: 1,
    });
  }
}

const CODER: LiveRoute = {
  provider: 'openai',
  model: 'coder-model',
  family: 'family-coder',
  apiKey: 'coder-key',
  baseUrl: 'https://api.commandcode.ai/provider',
};
const REVIEWER: LiveRoute = {
  provider: 'anthropic',
  model: 'reviewer-model',
  family: 'family-reviewer',
  apiKey: 'reviewer-key',
  baseUrl: 'https://api.anthropic.com',
};

/**
 * Every test goes through a fake transport. The default here is a fake with no script, so a test that
 * forgets to pass one still never reaches a network — there is no configuration of this suite that
 * calls a real model.
 */
function options(overrides: Partial<LiveExecutorOptions> = {}): LiveExecutorOptions {
  return {
    root: tempDir('buildasaas-live-root-'),
    image: 'node:20',
    checks: [{ name: 'build', command: ['pnpm', 'build'] }],
    maxRevisions: 2,
    coder: CODER,
    reviewer: REVIEWER,
    budget: { maxTokens: 1_000_000, capUsd: 10 },
    acceptanceCommand: ['node', 'acceptance.mjs'],
    runner: new FakeRunner(),
    transport: fakeModel([]),
    ...overrides,
  };
}

function configuration(id: 'A' | 'B' | 'C', ablations: readonly string[] = []): ResolvedConfiguration {
  return resolveConfiguration({
    id,
    ...(ablations.length === 0 ? {} : { ablations }),
    environment: 'sandbox',
    sets: ['primary'],
  });
}

async function run(
  settings: LiveExecutorOptions,
  task: Task,
  config: ResolvedConfiguration,
): Promise<TaskRunRecord> {
  return createLiveExecutor(settings).executor({
    task,
    configuration: config,
    repeat: 0,
    seed: 'test-seed',
    split: 'dev',
  });
}

describe('configuration maps to stages, never beyond them', () => {
  it('runs plan and code for A, adds test for B, and the full path for C', () => {
    expect(stagesFor(configuration('A'))).toEqual(['plan', 'code']);
    expect(stagesFor(configuration('B'))).toEqual(['plan', 'code', 'test']);
    expect(stagesFor(configuration('C'))).toEqual(['plan', 'code', 'test', 'review']);
  });

  it('drops the reviewer, memory and the gate for the ablations, and keeps the rest', () => {
    const ablated = configuration('C', ['no-memory', 'no-independent-reviewer', 'no-governance-gate']);
    expect(stagesFor(ablated)).toEqual(['plan', 'code', 'test', 'review']);
    expect(ablated.memory).toBe(false);
    expect(ablated.independentReviewer).toBe(false);
    expect(ablated.governanceGate).toBe(false);
  });
});

describe('the budget is one value for every configuration', () => {
  it('takes no configuration id, and enforces the same token ceiling and per-route cap', () => {
    const budget = runBudget({ budget: { maxTokens: 100, capUsd: 0.5 }, coder: CODER, reviewer: REVIEWER });
    budget.tokenBudget.reserve(100);
    expect(() => budget.tokenBudget.reserve(1)).toThrow(/token budget exceeded/);

    const route = routeKey(CODER.provider, CODER.model);
    budget.providerCaps.reserve(route, 0.4);
    expect(() => budget.providerCaps.reserve(route, 0.2)).toThrow(/cost cap exceeded/);
    // The reviewer route has its own headroom from the same value.
    budget.providerCaps.reserve(routeKey(REVIEWER.provider, REVIEWER.model), 0.4);
  });

  it('refuses a run whose calls cross the shared budget, and allows it above it', async () => {
    const { task } = corpus();
    const tooSmall = await run(options({ budget: { maxTokens: 5, capUsd: 10 } }), task, configuration('C'));
    expect(tooSmall.outcome).toBe('failed');
    expect(tooSmall.nullReason).toMatch(/token budget exceeded/);

    const enough = await run(options(), task, configuration('C'));
    expect(enough.outcome).toBe('succeeded');
  });
});

describe('the hidden acceptance suite is unreachable to the agent', () => {
  it('copies only the snapshot into the workspace and never the acceptance tests', async () => {
    const { task } = corpus();
    const settings = options();
    await run(settings, task, configuration('C'));

    const workspace = workspaceFor(settings.root, task.manifest.id, 'C', 0);
    expect(existsSync(join(workspace, 'package.json'))).toBe(true);
    expect(existsSync(join(workspace, '.acceptance'))).toBe(false);
    // The acceptance directory is not part of the snapshot, so it cannot be walked into by accident.
    expect(readFileSync(join(workspace, 'package.json'), 'utf8')).not.toContain(CANARY);
  });

  it('never puts the canary in a prompt, a request body or the recorded result', async () => {
    const { task } = corpus();
    const seen: Seen[] = [];
    const settings = options({ transport: fakeModel(seen) });
    const record = await run(settings, task, configuration('C'));

    for (const request of seen) {
      expect(request.body).not.toContain(CANARY);
      expect(request.url).not.toContain(CANARY);
    }
    expect(JSON.stringify(record)).not.toContain(CANARY);
    // And the run did reach a model, so "no prompt contained it" is a fact about a run that happened.
    expect(seen.length).toBeGreaterThan(0);
  });

  it('applies the acceptance suite only when the scorer runs, after the executor returned', async () => {
    const { root, task } = corpus();
    const settings = options({ root });
    const run_ = createLiveExecutor(settings);
    const record = await run_.executor({
      task,
      configuration: CONFIGURATION_C,
      repeat: 0,
      seed: 'test-seed',
      split: 'dev',
    });
    const workspace = workspaceFor(settings.root, task.manifest.id, 'C', 0);
    expect(existsSync(join(workspace, '.acceptance'))).toBe(false);

    const score = await run_.score({ task, record });
    expect(score.passed).toBe(true);
    expect(score.skipped).toBe(false);
    expect(existsSync(join(workspace, '.acceptance', 'main.acceptance.ts'))).toBe(true);
  });

  it('refuses to score without an acceptance command: a skip is not a pass', async () => {
    const { task } = corpus();
    const settings = options({ acceptanceCommand: [] });
    const run_ = createLiveExecutor(settings);
    const record = await run(settings, task, configuration('C'));
    await expect(run_.score({ task, record })).rejects.toThrow(/acceptance command/);
  });

  it('reports a skip in the record until the scorer has run', async () => {
    const { task } = corpus();
    const record = await run(options(), task, configuration('C'));
    expect(record.acceptance).toEqual({ passed: false, skipped: true });
    expect(record.requirementSatisfied).toBe(false);
  });
});

describe('the reviewer route is the reviewer’s model', () => {
  it('sends the review to the reviewer’s vendor and the coding to the coder’s', async () => {
    const { task } = corpus();
    const seen: Seen[] = [];
    await run(options({ transport: fakeModel(seen) }), task, configuration('C'));

    const codeRequests = seen.filter((request) => request.body.includes('You are the implementation agent'));
    const reviewRequests = seen.filter((request) => request.body.includes('You are the reviewer'));
    expect(codeRequests.length).toBeGreaterThan(0);
    expect(reviewRequests.length).toBeGreaterThan(0);
    for (const request of codeRequests) {
      expect(request.url).toContain('api.commandcode.ai');
    }
    for (const request of reviewRequests) {
      expect(request.url).toContain('api.anthropic.com');
    }
  });

  it('records the reviewer’s declared family, and a same-family reviewer is never a pass', async () => {
    const { task } = corpus();
    const independent = await run(options(), task, configuration('C'));
    expect(independent.reviewer).toEqual({
      provider: REVIEWER.provider,
      model: REVIEWER.model,
      family: REVIEWER.family,
    });
    expect(independent.reviewerIndependent).toBe(true);

    const sameFamily = await run(options(), task, configuration('C', ['no-independent-reviewer']));
    expect(sameFamily.reviewerIndependent).toBe(false);
    expect(sameFamily.reviewer?.model).toBe(CODER.model);
    expect(sameFamily.outcome).toBe('unresolved');
  });
});

describe('A, B and C all run against the fake model', () => {
  for (const id of ['A', 'B', 'C'] as const) {
    it(`configuration ${id} produces a live-labelled record`, async () => {
      const { task } = corpus();
      const record = await run(options(), task, configuration(id));
      expect(record.executor).toBe(LIVE_EXECUTOR);
      expect(record.configuration).toBe(id);
      expect(record.nullReason ?? record.outcome).toBe('succeeded');
      // A model answered, and the ledger saw the tokens it used.
      expect(record.efficiency.tokensIn).toBeGreaterThan(0);
      expect(record.efficiency.tokensOut).toBeGreaterThan(0);
    });
  }

  it('never labels a synthetic record live, and a live record never says synthetic', async () => {
    const { task } = corpus();
    const live = await run(options(), task, configuration('B'));
    expect(live.executor).toBe('live');
    expect(live.producer.provider).not.toBe('synthetic');
  });
});

describe('retries and malformed output are measured at the transport', () => {
  it('counts a retried 429 and the malformed body that ended a run', async () => {
    const counters: CallCounters = { calls: 0, retries: 0, malformedOutputs: 0 };
    let calls = 0;
    const inner: Transport = () => {
      calls += 1;
      return Promise.resolve(
        calls === 1
          ? { ok: false, status: 429, json: () => Promise.resolve({ error: { message: 'rate limited' } }), text: () => Promise.resolve('') }
          : { ok: true, status: 200, json: () => Promise.resolve('not an object'), text: () => Promise.resolve('') },
      );
    };
    const transport = countingTransport(inner, counters);

    const first = await transport('https://api.example.com/v1/chat/completions', { method: 'POST', headers: {} });
    await expect(first.json()).resolves.toEqual({ error: { message: 'rate limited' } });
    const second = await transport('https://api.example.com/v1/chat/completions', { method: 'POST', headers: {} });
    await expect(second.json()).resolves.toBe('not an object');

    expect(counters.calls).toBe(2);
    expect(counters.retries).toBe(1);
    expect(counters.malformedOutputs).toBe(1);
  });

  it('records both counters on a real run, zero when nothing went wrong', async () => {
    const { task } = corpus();
    const record = await run(options({ transport: fakeModel([]) }), task, configuration('B'));
    expect(record.retries).toBe(0);
    expect(record.malformedOutputs).toBe(0);
  });
});

describe('the runner scores after the executor, and the score decides the outcome', () => {
  it('folds a failed acceptance into the record and lets it never pass', async () => {
    const root = tempDir('buildasaas-live-split-');
    writeTaskFixture(root, { id: 'live-split', set: 'primary', seed: true });
    const tasks = loadTasks(root);
    // The agent's own checks pass; only the hidden acceptance fails. A run that succeeded on its
    // visible checks but not on the requirement is a failure, not a success.
    const settings = options({ root, runner: new FakeRunner((request) => (request.workspace === undefined ? 0 : 1)) });
    const live = createLiveExecutor(settings);

    const result = await runSplit({
      benchmarkRoot: root,
      tasks,
      split: { seed: 'test', devFraction: 1, algorithm: 'test', dev: tasks.map((task) => task.manifest.id), test: [] },
      splitName: 'dev',
      configuration: CONFIGURATION_C,
      repeats: 1,
      executor: live.executor,
      executorLabel: LIVE_EXECUTOR,
      confirmed: false,
      checksums: null,
      scorer: live.score,
      now: () => '2026-10-09T00:00:00.000Z',
    });

    const record = result.records[0];
    expect(record?.acceptance).toEqual({ passed: false, skipped: false });
    expect(record?.requirementSatisfied).toBe(false);
    expect(record?.outcome).toBe('failed');
    expect(result.report.findings.join(' ')).not.toContain('no model answered');
  });

  it('keeps a run that did not converge unresolved, whatever the acceptance says', async () => {
    const { task } = corpus();
    const settings = options({ runner: new FakeRunner(() => 1) });
    const record = await run(settings, task, configuration('C'));
    expect(record.outcome).toBe('unresolved');
    expect(record.acceptance).toEqual({ passed: false, skipped: true });
  });
});

describe('NoAcceptance during the run', () => {
  it('reports no cases at all, so the tester is not failed by an empty suite', async () => {
    await expect(new NoAcceptance().results()).resolves.toEqual([]);
  });

  it('keeps a run whose workspace was never created from scoring', async () => {
    const { task } = corpus();
    const settings = options();
    const run_ = createLiveExecutor(settings);
    const record = await run(settings, task, configuration('C'));
    const absent = { ...record, repeat: 9 };
    await expect(run_.score({ task, record: absent })).rejects.toThrow(/workspace is missing/);
  });
});

describe('a live run is refused unless the owner asked for it', () => {
  const complete: NodeJS.ProcessEnv = {
    LIVE_MODEL: '1',
    MODEL_API_KEY: 'k',
    MODEL_BASE_URL: 'https://api.commandcode.ai/provider',
    MODEL_NAME: 'coder-model',
    MODEL_PROVIDER: 'openai',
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

  it('refuses without LIVE_MODEL=1', () => {
    const result = loadLiveRun({ ...complete, LIVE_MODEL: '' }, { root: tempDir('x-'), confirmed: true });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toMatch(/LIVE_MODEL=1/);
    expect(result.ok ? '' : result.reason).not.toContain('k2');
  });

  it('refuses without the owner’s confirmation, even with LIVE_MODEL=1', () => {
    const result = loadLiveRun(complete, { root: tempDir('x-'), confirmed: false });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toMatch(/confirm-live/);
  });

  it('refuses a missing reviewer route rather than reviewing with the coder', () => {
    const partial = { ...complete, REVIEW_MODEL_NAME: '' };
    const result = loadLiveRun(partial, { root: tempDir('x-'), confirmed: true });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toMatch(/REVIEW_MODEL_NAME is required/);
  });

  it('refuses a missing budget rather than running unbounded', () => {
    const result = loadLiveRun({ ...complete, LIVE_BUDGET_TOKENS: '' }, { root: tempDir('x-'), confirmed: true });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toMatch(/LIVE_BUDGET_TOKENS is required/);
  });

  it('refuses an empty check list, because a path whose only checks are skipped can never pass', () => {
    const result = loadLiveRun({ ...complete, LIVE_AGENT_CHECKS: '[]' }, { root: tempDir('x-'), confirmed: true });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toMatch(/at least one check/);
  });

  it('builds a run when everything is supplied', () => {
    const root = tempDir('x-');
    const result = loadLiveRun(complete, { root, confirmed: true });
    expect(result.ok).toBe(true);
    expect(result.ok ? result.root : '').toBe(root);
  });
});

describe('the counting transport passes a body through unchanged', () => {
  it('returns the same value the inner transport returned', async () => {
    const counters: CallCounters = { calls: 0, retries: 0, malformedOutputs: 0 };
    const transport = countingTransport(() => Promise.resolve(fakeResponse('hello')), counters);
    const response = await transport('https://api.example.com/x', { method: 'POST', headers: {} });
    await expect(response.json()).resolves.toMatchObject({ choices: [{ message: { content: 'hello' } }] });
    expect(counters.malformedOutputs).toBe(0);
  });
});

describe('the workspace directory is derived from the run identity', () => {
  it('keeps two configurations and two repeats apart', () => {
    const a = workspaceFor('root', 'task', 'A', 0);
    const b = workspaceFor('root', 'task', 'B', 0);
    const repeat = workspaceFor('root', 'task', 'A', 1);
    expect(new Set([a, b, repeat]).size).toBe(3);
  });
});
