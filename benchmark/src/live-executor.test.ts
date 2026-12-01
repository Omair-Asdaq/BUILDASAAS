import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { OpenAiAdapter, routeKey } from '@buildasaas/model-gateway';
import { AGENT_PATH_PROMPT_VERSIONS, AUDIT_QUESTION_IDS, ROUTER_V1, ROUTER_V2 } from '@buildasaas/runtime';
import type { HttpResponse, Transport, CompletionRequest, ModelGateway } from '@buildasaas/model-gateway';
import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';
import { afterAll, describe, expect, it } from 'vitest';

import { resolveConfiguration } from './configurations.js';
import { CONFIGURATION_C, record, writeTaskFixture } from './fixtures.js';
import {
  ACCEPTANCE_IMAGE,
  AUDIT_HISTORY_FILE,
  LIVE_EXECUTOR,
  NoAcceptance,
  PYTHON_ACCEPTANCE_IMAGE,
  TRANSCRIPT_FILE,
  acceptanceRunsFor,
  countingTransport,
  createLiveExecutor,
  createLiveResearchPort,
  hostFailedToLaunch,
  LIVE_PROMPT_VERSIONS,
  LIVE_REQUEST_TIMEOUT_MS,
  liveRouteFrom,
  liveRunParts,
  loadLiveRun,
  loadRouter,
  needsReviewerRoute,
  reducedPromptVersion,
  retryHostLaunchFailures,
  runBudget,
  runKey,
  scoreDirFor,
  stagesFor,
  recordingTransport,
  TruncationRetry,
  workspaceFor,
} from './live-executor.js';
import type { TranscriptEntry } from './live-executor.js';
import { loadTasks } from './manifest.js';
import { snapshotProfile } from './offline-route.js';
import { runSplit } from './runner.js';
import type {
  LiveLoadResult,
  LiveRoute,
  LiveExecutorOptions,
  CallCounters,
} from './live-executor.js';
import { ACCEPTANCE_TIMEOUT_MS } from './live-executor.js';
import type { WebFetcher } from '@buildasaas/research';
import type { ResolvedConfiguration, Task, TaskRunRecord } from './types.js';
import type { RouterRules } from '@buildasaas/runtime';
import { sha256 } from './hash.js';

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

/**
 * A hidden test in the shape every seed task's is: it imports the run's workspace through the task
 * directory's own layout — `../snapshot/src/…`, one level up from `acceptance/` — so a test that
 * scores this file exercises the layout that import needs, not merely that some file was executed.
 */
const HIDDEN_TEST = [
  "import { describe, expect, it } from 'vitest';",
  "import { value } from '../snapshot/src/thing.js';",
  '',
  "describe('hidden', () => {",
  `  it('${CANARY}', () => {`,
  '    expect(value).toBe(1);',
  '  });',
  '});',
  '',
].join('\n');

/** A task whose hidden acceptance file carries the canary. */
function corpus(acceptanceBody = HIDDEN_TEST): {
  root: string;
  task: Task;
} {
  const root = tempDir('buildasaas-live-');
  const dir = writeTaskFixture(root, { id: 'live-1', set: 'primary', seed: true });
  mkdirSync(join(dir, 'snapshot', 'src'), { recursive: true });
  writeFileSync(join(dir, 'snapshot', 'src', 'thing.ts'), 'export const value = 1;\n', 'utf8');
  writeFileSync(join(dir, 'acceptance', 'main.acceptance.ts'), acceptanceBody, 'utf8');
  const task = loadTasks(root)[0];
  if (task === undefined) {
    throw new Error('the fixture corpus did not load');
  }
  return { root, task };
}

/**
 * The path a hidden test's own relative import names, on disk. The seeds import `rows.js` where the
 * source is `rows.ts`, which is the extension swap the runner's resolver performs for a TypeScript
 * importer — that the runner loads it is proven against the real image by the gated suite.
 */
function importTargetExists(testFile: string): boolean {
  const specifier = /from\s+'(\.[^']+)'/.exec(readFileSync(testFile, 'utf8'))?.[1];
  if (specifier === undefined) {
    throw new Error(`${testFile} declares no relative import`);
  }
  const target = resolve(dirname(testFile), specifier);
  return existsSync(target) || existsSync(target.replace(/\.js$/, '.ts'));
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
        ? JSON.stringify({
            summary: 'done',
            files: [{ path: 'src/a.ts', content: 'export const a = 1;\n' }],
          })
        : '1. implement it';
    return Promise.resolve(fakeResponse(content));
  };
}

function fakeResponse(content: string, status = 200, finishReason?: string): HttpResponse {
  // Both wire shapes, so the same fake answers the OpenAI-compatible and the Anthropic adapters.
  const body = {
    choices: [{ message: { content }, finish_reason: finishReason ?? undefined }],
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

const AUDIT_REFS: Readonly<Record<string, string>> = {
  'acceptance-criteria': 'spec',
  'changed-files-and-scope': 'file:src/a.ts',
  'test-evidence': 'check:build',
  'behavior-and-edge-cases': 'check:build',
  'compile-lint-regression': 'check:build',
  'final-state': 'final-state',
  'failure-and-security': 'policy',
  'backward-compatibility': 'diff',
  'privacy-and-secrets': 'secrets',
  'incomplete-work-and-risks': 'final-state',
};

/** A well-formed audit reply, citing only references the runtime supplies for the E fixture. */
function auditReply(verdict: 'APPROVE' | 'REJECT'): string {
  return JSON.stringify({
    verdict,
    answers: AUDIT_QUESTION_IDS.map((id) => ({
      question: id,
      answer: 'the criterion is met by the cited evidence',
      evidence: [AUDIT_REFS[id] ?? 'spec'],
      applicable: true,
      reason: null,
    })),
    feedback: verdict === 'REJECT' ? ['the change still fails the build check'] : [],
  });
}

class FakeRunner implements SandboxRunner {
  readonly requests: SandboxRunRequest[] = [];
  constructor(
    private readonly exitFor: (request: SandboxRunRequest) => number = () => 0,
    /**
     * What a *failing* run reports. The default keeps the diagnostic off stdout, which is where a
     * compiler actually writes it, so a test that means "stdout carries the reason" has to say so.
     */
    private readonly onFailure: { stdout: string; stderr: string } = {
      stdout: '',
      stderr: 'failed',
    },
  ) {}
  run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    this.requests.push(request);
    const exitCode = this.exitFor(request);
    return Promise.resolve({
      exitCode,
      stdout: exitCode === 0 ? 'ok' : this.onFailure.stdout,
      stderr: exitCode === 0 ? '' : this.onFailure.stderr,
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
  inputPerMillion: 0.15,
  outputPerMillion: 0.6,
};
const REVIEWER: LiveRoute = {
  provider: 'anthropic',
  model: 'reviewer-model',
  family: 'family-reviewer',
  apiKey: 'reviewer-key',
  baseUrl: 'https://api.anthropic.com',
  inputPerMillion: 3,
  outputPerMillion: 15,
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

function configuration(
  id: 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G',
  ablations: readonly string[] = [],
): ResolvedConfiguration {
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

describe('the reduced path names the prompt version that ran', () => {
  it('derives A and B’s labels from the runtime, unchanged from the hand-copied ones they replace', () => {
    expect(reducedPromptVersion(AGENT_PATH_PROMPT_VERSIONS.plan)).toBe('benchmark/reduced-plan@4');
    expect(reducedPromptVersion(AGENT_PATH_PROMPT_VERSIONS.code)).toBe('benchmark/reduced-code@5');
  });
});

describe('configuration maps to stages, never beyond them', () => {
  it('runs plan and code for A, adds test for B, and the full path for C', () => {
    expect(stagesFor(configuration('A'))).toEqual(['plan', 'code']);
    expect(stagesFor(configuration('B'))).toEqual(['plan', 'code', 'test']);
    expect(stagesFor(configuration('C'))).toEqual(['plan', 'code', 'test', 'review']);
  });

  it('drops the reviewer, memory and the gate for the ablations, and keeps the rest', () => {
    const ablated = configuration('C', [
      'no-memory',
      'no-independent-reviewer',
      'no-governance-gate',
    ]);
    expect(stagesFor(ablated)).toEqual(['plan', 'code', 'test', 'review']);
    expect(ablated.memory).toBe(false);
    expect(ablated.independentReviewer).toBe(false);
    expect(ablated.governanceGate).toBe(false);
  });
});


describe('the research flag is read by the live executor', () => {
  const stagesRan = (record: TaskRunRecord): string[] =>
    (['plan', 'code', 'test', 'review'] as const).filter(
      (stage) => record.stageWallClockMs[stage] !== null,
    );

  it('runs the research step only for the full arm, and both arms run the same downstream stages', async () => {
    const { task } = corpus();
    const fullCalls: string[] = [];
    const full = await run(
      options({
        research: (request) => {
          fullCalls.push(request.task.manifest.id);
          return Promise.resolve({ sources: 2, calls: 1, detail: 'two quoted sources verified' });
        },
      }),
      task,
      configuration('C'),
    );
    expect(fullCalls).toEqual([task.manifest.id]);
    expect(full.research).toMatchObject({ scheduled: true, calls: 1, sources: 2 });
    expect(full.outcome).toBe('succeeded');

    const ablatedCalls: string[] = [];
    const ablated = await run(
      options({
        research: () => {
          ablatedCalls.push('called');
          return Promise.resolve({ sources: 1, calls: 1, detail: 'must not run' });
        },
      }),
      task,
      configuration('C', ['no-research']),
    );
    expect(ablatedCalls).toEqual([]);
    expect(ablated.research).toMatchObject({ scheduled: false, calls: 0, sources: 0 });
    expect(ablated.outcome).toBe('succeeded');

    // Same downstream work in both arms: the ablation removes research and nothing else.
    expect(stagesRan(full)).toEqual(['plan', 'code', 'test', 'review']);
    expect(stagesRan(ablated)).toEqual(['plan', 'code', 'test', 'review']);
  });

  it('reports when the full arm has no research port wired instead of pretending it researched', async () => {
    const { task } = corpus();
    const record = await run(options(), task, configuration('C'));
    expect(record.research).toMatchObject({ scheduled: true, calls: 0, sources: 0 });
    expect(record.research?.detail).toMatch(/no live research port was wired/);
    expect(record.outcome).toBe('succeeded');
  });

  it('passes the verified research artifact to planning instead of merely writing a file', async () => {
    const { task } = corpus();
    const seen: Seen[] = [];
    const record = await run(
      options({
        transport: fakeModel(seen),
        research: () =>
          Promise.resolve({
            sources: 1,
            calls: 1,
            detail: 'one source verified',
            artifact: { answer: '404', citations: ['https://example.test/404'] },
          }),
      }),
      task,
      configuration('C'),
    );
    expect(record.outcome).toBe('succeeded');
    expect(record.research?.artifact).toMatchObject({ answer: '404' });
    // The plan prompt is the first completion; it must carry the verified answer, not just the raw brief.
    expect(
      seen.some(
        (entry) => entry.body.includes('Verified research findings') && entry.body.includes('Answer: 404'),
      ),
    ).toBe(true);
  });
});

describe('the live research port gates every fetch and the artifact write', () => {
  function researchTask(): { task: Task; workspaceDir: string; url: string } {
    const root = tempDir('buildasaas-research-');
    const dir = writeTaskFixture(root, { id: 'research-1', set: 'semester-research' });
    const url = 'https://example.test/answer';
    writeFileSync(
      join(dir, 'snapshot', 'sources.json'),
      `${JSON.stringify([{ url, quote: 'the answer is 404' }], null, 2)}\n`,
      'utf8',
    );
    const task = loadTasks(root, 'semester')[0];
    if (task === undefined) {
      throw new Error('the research fixture did not load');
    }
    return { task, workspaceDir: tempDir('buildasaas-research-ws-'), url };
  }

  function fetcherFor(body: string): WebFetcher & { calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      fetch: (url) => {
        calls.push(url);
        return Promise.resolve({ ok: true, status: 200, contentType: 'text/plain', body });
      },
    };
  }

  it('a denied fetch has no side effect and writes nothing', async () => {
    const { task, workspaceDir } = researchTask();
    const fetcher = fetcherFor('the answer is 404');
    const port = createLiveResearchPort({ fetcher });
    let completions = 0;
    const result = await port({
      task,
      runId: 'r',
      spec: 'what is the answer?',
      workspaceDir,
      configuration: configuration('C'),
      now: Date.now,
      actor: 'test',
      policy: { authorize: () => ({ result: 'deny' as const, reason: 'blocked by test', at: 'now' }) },
      complete: () => {
        completions += 1;
        return Promise.resolve(JSON.stringify({ answer: '404', citations: ['https://example.test/answer'] }));
      },
    });
    expect(fetcher.calls).toEqual([]);
    expect(completions).toBe(0);
    expect(existsSync(join(workspaceDir, 'research-answer.json'))).toBe(false);
    expect(result.sources).toBe(0);
    expect(result.decisions?.[0]).toMatchObject({ action: 'web_fetch', result: 'deny' });
  });

  it('a denied write decides before the model and leaves no file', async () => {
    const { task, workspaceDir, url } = researchTask();
    const fetcher = fetcherFor('the answer is 404');
    const port = createLiveResearchPort({ fetcher });
    let completions = 0;
    const result = await port({
      task,
      runId: 'r',
      spec: 'what is the answer?',
      workspaceDir,
      configuration: configuration('C'),
      now: Date.now,
      actor: 'test',
      policy: {
        authorize: (request) =>
          request.action === 'write'
            ? { result: 'deny' as const, reason: 'no write', at: 'now' }
            : { result: 'allow' as const, reason: 'ok', at: 'now' },
      },
      complete: () => {
        completions += 1;
        return Promise.resolve(JSON.stringify({ answer: '404', citations: [url] }));
      },
    });
    expect(fetcher.calls).toEqual([url]);
    expect(completions).toBe(0);
    expect(existsSync(join(workspaceDir, 'research-answer.json'))).toBe(false);
    expect(result.artifact ?? null).toBeNull();
    expect(result.decisions?.some((entry) => entry.action === 'write' && entry.result === 'deny')).toBe(true);
  });

  it('an allowed fetch and write preserves the artifact for the planner', async () => {
    const { task, workspaceDir, url } = researchTask();
    const fetcher = fetcherFor('the answer is 404');
    const port = createLiveResearchPort({ fetcher });
    const result = await port({
      task,
      runId: 'r',
      spec: 'what is the answer?',
      workspaceDir,
      configuration: configuration('C'),
      now: Date.now,
      actor: 'test',
      policy: { authorize: () => ({ result: 'allow' as const, reason: 'ok', at: 'now' }) },
      complete: () => Promise.resolve(JSON.stringify({ answer: '404', citations: [url] })),
    });
    expect(fetcher.calls).toEqual([url]);
    expect(result.artifact).toEqual({ answer: '404', citations: [url] });
    const written = JSON.parse(readFileSync(join(workspaceDir, 'research-answer.json'), 'utf8')) as {
      answer: string;
      citations: string[];
    };
    expect(written).toEqual({ answer: '404', citations: [url] });
  });
});

describe('the scorer dispatches by hidden-suite type', () => {
  it('runs a Python suite in the Python image with /workspace, and a TS suite with the configured command', () => {
    const taskWith = (acceptance: string[]): Task => ({ manifest: { acceptance } }) as unknown as Task;
    const py = taskWith(['acceptance/main.acceptance.py']);
    const ts = taskWith(['acceptance/main.acceptance.ts']);
    expect(acceptanceRunsFor(py, { acceptanceCommand: ['node', 'run.mjs'] })).toEqual([
      { image: PYTHON_ACCEPTANCE_IMAGE, command: ['python', '/workspace/acceptance/main.acceptance.py'] },
    ]);
    expect(
      acceptanceRunsFor(ts, { acceptanceCommand: ['node', 'run.mjs'], acceptanceImage: 'acceptance:test' }),
    ).toEqual([{ image: 'acceptance:test', command: ['node', 'run.mjs', 'acceptance/main.acceptance.ts'] }]);
    const mixed = taskWith(['a.ts', 'b.py']);
    expect(acceptanceRunsFor(mixed, { acceptanceCommand: ['node', 'run.mjs'] }).map((run) => run.image)).toEqual([
      PYTHON_ACCEPTANCE_IMAGE,
      ACCEPTANCE_IMAGE,
    ]);
  });
});

const pythonDocker = process.env.SEMESTER_PYTHON_DOCKER === '1';
describe.skipIf(!pythonDocker)('the normal scorer measures a Python issue fixture in the Docker sandbox', () => {
  it('fails on the broken revision and passes with the fixed reference', async () => {
    const root = tempDir('buildasaas-python-score-');
    const semesterRoot = fileURLToPath(new URL('../semester', import.meta.url));
    const task = loadTasks(semesterRoot, 'semester').find(
      (entry) => entry.manifest.id === 'py04-pydantic-14089-copy-defer-build-mock',
    );
    if (task === undefined) {
      throw new Error('the pydantic #14089 fixture is missing');
    }
    const workspaceDir = workspaceFor(root, task.manifest.id, 'D', 0);
    mkdirSync(workspaceDir, { recursive: true });
    cpSync(join(task.dir, task.manifest.snapshot), workspaceDir, { recursive: true });
    const { score } = createLiveExecutor({
      root,
      image: 'unused',
      checks: [],
      maxRevisions: 1,
      coder: CODER,
      reviewer: REVIEWER,
      budget: { maxTokens: 10_000, capUsd: 1 },
      acceptanceCommand: ['node', 'unused'],
      transport: fakeModel([]),
      pythonAcceptanceImage: PYTHON_ACCEPTANCE_IMAGE,
    });
    const entry = record({ taskId: task.manifest.id, taskSet: task.manifest.set, configuration: 'D', repeat: 0 });

    const broken = await score({ task, record: entry });
    expect(broken.passed).toBe(false);
    expect(broken.detail).toContain('acceptance failed');
    expect(broken.detail).toMatch(/RecursionError/);

    // The same workspace with the fixed reference: the normal scorer now passes it.
    cpSync(join(task.dir, 'reference'), workspaceDir, { recursive: true });
    const fixed = await score({ task, record: entry });
    expect(fixed.passed).toBe(true);
  }, 180_000);
});

describe('the budget is one value for every configuration', () => {
  it('takes no configuration id, and enforces the same token ceiling and per-route cap', () => {
    const budget = runBudget({
      budget: { maxTokens: 100, capUsd: 0.5 },
      coder: CODER,
      reviewer: REVIEWER,
    });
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
    const tooSmall = await run(
      options({ budget: { maxTokens: 5, capUsd: 10 } }),
      task,
      configuration('C'),
    );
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

  it('starts every run from the snapshot alone, whatever an earlier run left behind', async () => {
    const { task } = corpus();
    const seen: Seen[] = [];
    const settings = options({ transport: fakeModel(seen) });
    // What an earlier pass of the same task, configuration and repeat left behind: an invented file in
    // the workspace and a stale baseline beside it.
    const workspace = workspaceFor(settings.root, task.manifest.id, 'C', 0);
    mkdirSync(join(workspace, 'src'), { recursive: true });
    writeFileSync(
      join(workspace, 'src', 'leftover.ts'),
      'export const leftover: number = "from an earlier run";\n',
    );
    mkdirSync(join(workspace, '..', 'snapshot'), { recursive: true });
    writeFileSync(join(workspace, '..', 'snapshot', 'stale.txt'), 'stale baseline\n');

    await run(settings, task, configuration('C'));

    expect(existsSync(join(workspace, 'src', 'leftover.ts'))).toBe(false);
    expect(existsSync(join(workspace, '..', 'snapshot', 'stale.txt'))).toBe(false);
    expect(existsSync(join(workspace, 'package.json'))).toBe(true);
    for (const request of seen) {
      expect(request.body).not.toContain('from an earlier run');
    }
  });

  it('keeps every model exchange beside the workspace, and never a header', async () => {
    const { task } = corpus();
    const seen: Seen[] = [];
    const settings = options({ transport: fakeModel(seen) });
    await run(settings, task, configuration('C'));

    const path = join(workspaceFor(settings.root, task.manifest.id, 'C', 0), '..', TRANSCRIPT_FILE);
    const text = readFileSync(path, 'utf8');
    const entries = text
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { status: number; request: unknown; reply: unknown });
    expect(entries).toHaveLength(seen.length);
    expect(entries.every((entry) => entry.status === 200 && entry.reply !== null)).toBe(true);
    expect(text).toContain('You are the implementation agent');
    // The keys travel in headers, and a header is never kept.
    expect(text).not.toContain('coder-key');
    expect(text).not.toContain('reviewer-key');
  });

  it('keeps a call that threw, and why it threw', async () => {
    const { task } = corpus();
    const answered = fakeModel([]);
    let calls = 0;
    const transport: Transport = (url, init) => {
      calls += 1;
      return calls === 2
        ? Promise.reject(new Error('request timed out after 180000 ms'))
        : answered(url, init);
    };
    const settings = options({ transport });
    await run(settings, task, configuration('C'));

    const path = join(workspaceFor(settings.root, task.manifest.id, 'C', 0), '..', TRANSCRIPT_FILE);
    const entries = readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { status: number | null; error?: string });
    expect(entries[1]).toMatchObject({
      status: null,
      error: 'Error: request timed out after 180000 ms',
    });
  });

  it('asks the QA model for a bounded reasoning effort, and only the QA model', async () => {
    const { task } = corpus();
    const seen: Seen[] = [];
    // The reviewer's route on the OpenAI wire, as the live benchmark's is: the Anthropic adapter does not
    // send the setting.
    const reviewer = {
      ...REVIEWER,
      provider: 'openai' as const,
      baseUrl: 'https://api.commandcode.ai/provider',
    };
    await run(options({ transport: fakeModel(seen), reviewer }), task, configuration('C'));
    const qa = seen.filter((request) => request.body.includes('You are the QA specialist'));
    expect(qa.length).toBeGreaterThan(0);
    for (const request of seen) {
      const effort = (JSON.parse(request.body) as { reasoning_effort?: string }).reasoning_effort;
      expect(effort).toBe(request.body.includes('You are the QA specialist') ? 'low' : undefined);
    }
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

  it('shows A and C the same repository: the snapshot, and still never the hidden suite', async () => {
    for (const id of ['A', 'C'] as const) {
      const { task } = corpus();
      const seen: Seen[] = [];
      await run(options({ transport: fakeModel(seen) }), task, configuration(id));
      const coder = seen.find((request) => request.body.includes('implementation agent'));
      // The coder is shown the code it is asked to change — not left to guess its path and format.
      expect(coder?.body).toContain('--- src/thing.ts');
      expect(coder?.body).toContain('export const value = 1;');
      for (const request of seen) {
        expect(request.body).not.toContain(CANARY);
      }
    }
  });

  it('gives a configuration with memory the frozen lessons, and A none of them', async () => {
    const lessons = [
      {
        id: 'lesson-1',
        statement: 'Follow the fixture brief exactly; keep its existing exports.',
        topic: 'module',
        source: 'benchmark-training:dev',
        validatedAt: '2026-10-17T00:00:00.000Z',
      },
    ];
    for (const id of ['A', 'C'] as const) {
      const { task } = corpus();
      const seen: Seen[] = [];
      const record = await run(
        options({ transport: fakeModel(seen), lessons }),
        task,
        configuration(id),
      );
      const coder = seen.find((request) => request.body.includes('implementation agent'));
      if (id === 'C') {
        expect(coder?.body).toContain('Follow the fixture brief exactly');
        expect(record.memoryEnabled).toBe(true);
      } else {
        expect(coder?.body).not.toContain('Follow the fixture brief exactly');
        expect(record.memoryEnabled).toBe(false);
      }
    }
  });

  it('keeps memory but seeds no lesson under the no-lessons ablation', async () => {
    const lessons = [
      {
        id: 'lesson-1',
        statement: 'Follow the fixture brief exactly; keep its existing exports.',
        topic: 'module',
        source: 'benchmark-training:dev',
        validatedAt: '2026-10-17T00:00:00.000Z',
      },
    ];
    const { task } = corpus();
    const seen: Seen[] = [];
    const record = await run(
      options({ transport: fakeModel(seen), lessons }),
      task,
      configuration('C', ['no-lessons']),
    );
    expect(record.memoryEnabled).toBe(true);
    expect(record.ablations).toEqual(['no-lessons']);
    for (const request of seen) {
      expect(request.body).not.toContain('Follow the fixture brief exactly');
    }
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
    const scoreDir = scoreDirFor(settings.root, task.manifest.id, 'C', 0);
    // Nothing of the answer key exists while the agent is running, in either tree.
    expect(existsSync(scoreDir)).toBe(false);
    expect(existsSync(join(workspace, '.acceptance'))).toBe(false);
    expect(existsSync(join(workspace, 'acceptance'))).toBe(false);

    const score = await run_.score({ task, record });
    expect(score.passed).toBe(true);
    expect(score.skipped).toBe(false);
    expect(existsSync(join(scoreDir, 'acceptance', 'main.acceptance.ts'))).toBe(true);
    // The hidden tests still never touch the tree the agent produced.
    expect(existsSync(join(workspace, '.acceptance'))).toBe(false);
    expect(existsSync(join(workspace, 'acceptance'))).toBe(false);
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
    expect(record.acceptance).toEqual({ passed: false, skipped: true, detail: null });
    expect(record.requirementSatisfied).toBe(false);
  });
});

describe('the scorer rebuilds the task directory’s own layout', () => {
  it('puts the run’s work under the manifest’s snapshot, beside the hidden test that imports it', async () => {
    const { root, task } = corpus();
    const runner = new FakeRunner();
    const run_ = createLiveExecutor(options({ root, runner }));
    const record = await run_.executor({
      task,
      configuration: CONFIGURATION_C,
      repeat: 0,
      seed: 'test-seed',
      split: 'dev',
    });

    const score = await run_.score({ task, record });
    expect(score.passed).toBe(true);

    const workspace = workspaceFor(root, task.manifest.id, 'C', 0);
    const scoreDir = scoreDirFor(root, task.manifest.id, 'C', 0);
    const request = runner.requests[runner.requests.length - 1];
    // The scored root is the task directory reproduced — not the workspace the agent wrote into.
    expect(request?.workspace).toBe(scoreDir);
    expect(request?.workspace).not.toBe(workspace);
    expect(request?.image).toBe(ACCEPTANCE_IMAGE);
    expect(existsSync(join(scoreDir, 'snapshot', 'src', 'thing.ts'))).toBe(true);
    // `../snapshot/src/thing.js`, from `acceptance/main.acceptance.ts`, resolves.
    expect(importTargetExists(join(scoreDir, 'acceptance', 'main.acceptance.ts'))).toBe(true);
  });

  it('names the hidden tests the manifest declares on the command line', async () => {
    const { task } = corpus();
    const runner = new FakeRunner();
    const run_ = createLiveExecutor(
      options({ runner, acceptanceCommand: ['node', '/opt/acceptance/run.mjs'] }),
    );
    const record = await run_.executor({
      task,
      configuration: CONFIGURATION_C,
      repeat: 0,
      seed: 'test-seed',
      split: 'dev',
    });
    await run_.score({ task, record });

    const request = runner.requests[runner.requests.length - 1];
    expect(request?.command).toEqual([
      'node',
      '/opt/acceptance/run.mjs',
      'acceptance/main.acceptance.ts',
    ]);
  });

  it('follows the manifest’s snapshot name rather than assuming it is "snapshot"', async () => {
    const root = tempDir('buildasaas-live-manifest-');
    const dir = writeTaskFixture(root, { id: 'renamed', set: 'primary' });
    renameSync(join(dir, 'snapshot'), join(dir, 'repo'));
    const manifestPath = join(dir, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { snapshot: string };
    manifest.snapshot = 'repo';
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    mkdirSync(join(dir, 'repo', 'src'), { recursive: true });
    writeFileSync(join(dir, 'repo', 'src', 'thing.ts'), 'export const value = 1;\n', 'utf8');
    writeFileSync(
      join(dir, 'acceptance', 'main.acceptance.ts'),
      HIDDEN_TEST.replace('../snapshot/', '../repo/'),
      'utf8',
    );

    const task = loadTasks(root)[0];
    if (task === undefined) {
      throw new Error('the renamed fixture corpus did not load');
    }
    const run_ = createLiveExecutor(options({ root, runner: new FakeRunner() }));
    const record = await run_.executor({
      task,
      configuration: configuration('A'),
      repeat: 0,
      seed: 'test-seed',
      split: 'dev',
    });
    const score = await run_.score({ task, record });

    expect(score.passed).toBe(true);
    const scoreDir = scoreDirFor(root, 'renamed', 'A', 0);
    expect(existsSync(join(scoreDir, 'repo', 'package.json'))).toBe(true);
    expect(existsSync(join(scoreDir, 'snapshot'))).toBe(false);
    expect(importTargetExists(join(scoreDir, 'acceptance', 'main.acceptance.ts'))).toBe(true);
  });
});

describe('the reviewer route is the reviewer’s model', () => {
  it('sends the review to the reviewer’s vendor and the coding to the coder’s', async () => {
    const { task } = corpus();
    const seen: Seen[] = [];
    await run(options({ transport: fakeModel(seen) }), task, configuration('C'));

    const codeRequests = seen.filter((request) =>
      request.body.includes('You are the implementation agent'),
    );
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

  it('records the reviewer’s declared family; the ablation reviews same-family but is never independent', async () => {
    const { task } = corpus();
    const independent = await run(options(), task, configuration('C'));
    expect(independent.reviewer).toEqual({
      provider: REVIEWER.provider,
      model: REVIEWER.model,
      family: REVIEWER.family,
    });
    expect(independent.reviewerIndependent).toBe(true);

    // The ablation removes independence, not the review: the coder's own route reviews the candidate,
    // its verdict counts, and the record says the review was not independent.
    const sameFamily = await run(options(), task, configuration('C', ['no-independent-reviewer']));
    expect(sameFamily.reviewerIndependent).toBe(false);
    expect(sameFamily.reviewer?.model).toBe(CODER.model);
    expect(sameFamily.outcome).toBe('succeeded');

    // The declared configuration is what permits it: an independent configuration given a same-family
    // reviewer route is still refused, never passed off as an independent review.
    const refused = await run(options({ reviewer: CODER }), task, configuration('C'));
    expect(refused.outcome).toBe('unresolved');
  });
});

describe('a reviewer route is required by exactly the configurations that review independently', () => {
  it('is required by C and not by A, B, or C without its independent reviewer', () => {
    expect(needsReviewerRoute(configuration('A'))).toBe(false);
    expect(needsReviewerRoute(configuration('B'))).toBe(false);
    expect(needsReviewerRoute(configuration('C'))).toBe(true);
    expect(needsReviewerRoute(configuration('C', ['no-independent-reviewer']))).toBe(false);
  });

  it('refuses an independent review with no reviewer route, before it reaches the model', async () => {
    const { task } = corpus();
    const seen: Seen[] = [];
    const settings = options({ reviewer: undefined, transport: fakeModel(seen) });
    await expect(run(settings, task, configuration('C'))).rejects.toThrow(/REVIEW_MODEL_NAME/);
    // Nothing was asked of a model, and no workspace was built: the refusal comes first.
    expect(seen).toEqual([]);
    expect(existsSync(workspaceFor(settings.root, task.manifest.id, 'C', 0))).toBe(false);
  });

  it('runs a configuration that reviews with the coder’s model, which needs no separate route', async () => {
    const { task } = corpus();
    const ablated = await run(
      options({ reviewer: undefined, transport: fakeModel([]) }),
      task,
      configuration('C', ['no-independent-reviewer']),
    );
    expect(ablated.reviewerIndependent).toBe(false);
    expect(ablated.reviewer?.model).toBe(CODER.model);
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
  it('retries a structured-output rejection without response_format', async () => {
    const counters: CallCounters = { calls: 0, retries: 0, malformedOutputs: 0 };
    const requests: CompletionRequest[] = [];
    const inner: ModelGateway = {
      complete: (request) => {
        requests.push(request);
        if (request.responseFormat !== undefined) {
          return Promise.reject(
            new Error(
              'all providers failed: openai ({"error":{"message":"This model does not support structured output. Remove it and retry."}})',
            ),
          );
        }
        return Promise.resolve({
          text: '{"ok":true}',
          provider: 'openai',
          model: 'fake-1',
          tokensIn: 1,
          tokensOut: 1,
          reasoningTokens: null,
          cached: false,
          cacheKind: 'none',
          similarity: null,
          costUsd: 0,
          latencyMs: 1,
          finishReason: 'stop',
        });
      },
      embed: () => Promise.resolve([]),
      stream: async function* (): AsyncGenerator<string> {},
      cacheStats: () => ({ hits: 0, misses: 0, rate: 0, savedUsd: 0, savedTokens: 0 }),
      embeddingCacheStats: () => ({ hits: 0, misses: 0, rate: 0, savedTokens: 0 }),
    };
    const retry = new TruncationRetry(inner, counters, 24576);
    const result = await retry.complete({
      tier: 'L',
      prompt: 'return JSON',
      responseFormat: { type: 'json_object' },
    });

    expect(result.text).toBe('{"ok":true}');
    expect(requests).toHaveLength(2);
    expect(requests[0]?.responseFormat).toEqual({ type: 'json_object' });
    expect(requests[1]?.responseFormat).toBeUndefined();
    expect(counters.retries).toBe(1);
  });

  it('counts a retried 429 and the malformed body that ended a run', async () => {
    const counters: CallCounters = { calls: 0, retries: 0, malformedOutputs: 0 };
    let calls = 0;
    const inner: Transport = () => {
      calls += 1;
      return Promise.resolve(
        calls === 1
          ? {
              ok: false,
              status: 429,
              json: () => Promise.resolve({ error: { message: 'rate limited' } }),
              text: () => Promise.resolve(''),
            }
          : {
              ok: true,
              status: 200,
              json: () => Promise.resolve('not an object'),
              text: () => Promise.resolve(''),
            },
      );
    };
    const transport = countingTransport(inner, counters);

    const first = await transport('https://api.example.com/v1/chat/completions', {
      method: 'POST',
      headers: {},
    });
    await expect(first.json()).resolves.toEqual({ error: { message: 'rate limited' } });
    const second = await transport('https://api.example.com/v1/chat/completions', {
      method: 'POST',
      headers: {},
    });
    await expect(second.json()).resolves.toBe('not an object');

    expect(counters.calls).toBe(2);
    expect(counters.retries).toBe(1);
    expect(counters.malformedOutputs).toBe(1);
  });

  it('counts the retry of a dropped connection, and not the call after a timeout', async () => {
    const counters: CallCounters = { calls: 0, retries: 0, malformedOutputs: 0 };
    const errors = [
      new TypeError('fetch failed'),
      undefined,
      new DOMException('timed out', 'TimeoutError'),
      undefined,
    ];
    let calls = 0;
    const inner: Transport = () => {
      const error = errors[calls];
      calls += 1;
      return error === undefined
        ? Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({}),
            text: () => Promise.resolve(''),
          })
        : Promise.reject(error);
    };
    const transport = countingTransport(inner, counters);
    const call = (): Promise<unknown> =>
      transport('https://api.example.com/v1/chat/completions', { method: 'POST', headers: {} });

    await expect(call()).rejects.toThrow('fetch failed');
    await call();
    await expect(call()).rejects.toThrow('timed out');
    await call();

    expect(counters.calls).toBe(4);
    expect(counters.retries).toBe(1);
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
    // visible checks but not on the requirement is a failure, not a success. The two are told apart by
    // image: the agent's checks run in `options.image`, the acceptance suite in the acceptance image.
    const settings = options({
      root,
      runner: new FakeRunner((request) => (request.image === ACCEPTANCE_IMAGE ? 1 : 0)),
    });
    const live = createLiveExecutor(settings);

    const result = await runSplit({
      benchmarkRoot: root,
      tasks,
      split: {
        seed: 'test',
        devFraction: 1,
        algorithm: 'test',
        dev: tasks.map((task) => task.manifest.id),
        test: [],
      },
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
    expect(record?.acceptance.passed).toBe(false);
    expect(record?.acceptance.skipped).toBe(false);
    // The suite's own report is carried out on the record, not only its verdict.
    expect(record?.acceptance.detail ?? '').toContain('acceptance');
    expect(record?.requirementSatisfied).toBe(false);
    expect(record?.outcome).toBe('failed');
    expect(result.report.findings.join(' ')).not.toContain('no model answered');
  });

  it('keeps a run that did not converge unresolved, whatever the acceptance says', async () => {
    const { task } = corpus();
    const settings = options({ runner: new FakeRunner(() => 1) });
    const record = await run(settings, task, configuration('C'));
    expect(record.outcome).toBe('unresolved');
    expect(record.acceptance).toEqual({ passed: false, skipped: true, detail: null });
  });
});

/**
 * Measured live 2026-10-12 (pilot6, dev split): every report of `005a-soft-delete-filter-repository` in
 * configurations A and C read `acceptance failed: … Tests  no tests` and named no cause at all, because
 * vitest writes a failing *assertion* to stdout and a suite that failed to **load** to stderr. The
 * record kept the stream with the summary and discarded the one with the reason.
 */
describe('a suite that failed to load names its cause (005a diagnosis)', () => {
  // The two streams as the container actually produced them, measured on the retained pilot6 workspace.
  const COLLECTION_STDOUT = [
    ' RUN  v2.1.9 /workspace',
    '',
    ' ❯ acceptance/main.acceptance.ts (0 test)',
    '',
    ' Test Files  1 failed (1)',
    '      Tests  no tests',
    '',
  ].join('\n');
  const COLLECTION_STDERR = [
    ' Failed Suites 1 ',
    '',
    ' FAIL  acceptance/main.acceptance.ts [ acceptance/main.acceptance.ts ]',
    'ReferenceError: module is not defined in ES module scope',
    ' ❯ snapshot/src/db.js:19:1',
    '',
  ].join('\n');

  async function scored(onFailure: { stdout: string; stderr: string }): Promise<string> {
    const { task } = corpus();
    const runner = new FakeRunner(
      (request) => (request.image === ACCEPTANCE_IMAGE ? 1 : 0),
      onFailure,
    );
    const live = createLiveExecutor(options({ runner }));
    const record = await live.executor({
      task,
      configuration: configuration('A'),
      repeat: 0,
      seed: 'test-seed',
      split: 'dev',
    });
    const score = await live.score({ task, record });
    expect(score.passed).toBe(false);
    return score.detail;
  }

  it('carries the collection error out of stderr into the record', async () => {
    const detail = await scored({ stdout: COLLECTION_STDOUT, stderr: COLLECTION_STDERR });

    expect(detail).toContain('ReferenceError: module is not defined in ES module scope');
    // The report keeps first place; the cause follows it rather than replacing it.
    expect(detail).toMatch(/Tests {2}no tests[\s\S]*ReferenceError/);
  });

  it('leaves an assertion failure as the report it is, adding nothing when stderr is empty', async () => {
    const detail = await scored({ stdout: '× expected 1 to be 2', stderr: '' });

    expect(detail).toBe('acceptance failed: × expected 1 to be 2');
  });
});

describe('a failed check names its cause (Phase L pilot fix)', () => {
  it('carries a check’s stdout diagnostic into the run’s null reason, not a bare exit code', async () => {
    // Measured live 2026-10-12: config B's 005a and 006b both recorded `check 'check-1' did not pass:
    // exited 2` while tsc's own `error TS2307` lines sat on stdout, which the runner had discarded.
    const { task } = corpus();
    const runner = new FakeRunner(() => 2, {
      stdout: "error TS2307: Cannot find module 'knex'.",
      stderr: '',
    });

    const record = await run(options({ runner }), task, configuration('B'));

    expect(record.outcome).toBe('failed');
    expect(record.nullReason ?? '').toContain("Cannot find module 'knex'");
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
  const coderOnly: NodeJS.ProcessEnv = {
    LIVE_MODEL: '1',
    MODEL_API_KEY: 'k',
    MODEL_BASE_URL: 'https://api.commandcode.ai/provider',
    MODEL_NAME: 'coder-model',
    MODEL_PROVIDER: 'openai',
    MODEL_FAMILY: 'family-coder',
    MODEL_PRICE_IN: '0.15',
    MODEL_PRICE_OUT: '0.6',
    LIVE_AGENT_IMAGE: 'node:20',
    LIVE_AGENT_CHECKS: '[["pnpm","build"]]',
    LIVE_ACCEPTANCE_COMMAND: '["node","/opt/acceptance/run.mjs"]',
    LIVE_BUDGET_TOKENS: '1000000',
    LIVE_BUDGET_CAP_USD: '10',
  };
  const withReviewer: NodeJS.ProcessEnv = {
    ...coderOnly,
    REVIEW_MODEL_API_KEY: 'k2',
    REVIEW_MODEL_BASE_URL: 'https://api.anthropic.com',
    REVIEW_MODEL_NAME: 'reviewer-model',
    REVIEW_MODEL_PROVIDER: 'anthropic',
    REVIEW_MODEL_FAMILY: 'family-reviewer',
    REVIEW_MODEL_PRICE_IN: '3',
    REVIEW_MODEL_PRICE_OUT: '15',
  };

  const load = (
    env: NodeJS.ProcessEnv,
    confirmed: boolean,
    needsReviewer: boolean,
  ): LiveLoadResult =>
    loadLiveRun(env, { root: tempDir('x-'), confirmed, needsReviewerRoute: needsReviewer });

  it('refuses without LIVE_MODEL=1', () => {
    const result = load({ ...coderOnly, LIVE_MODEL: '' }, true, false);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toMatch(/LIVE_MODEL=1/);
  });

  it('refuses a route with no published rate, because an unpriced route records a cost of zero', () => {
    const result = load({ ...coderOnly, MODEL_PRICE_OUT: '' }, true, false);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toMatch(/MODEL_PRICE_OUT is required/);
  });

  it('refuses without the owner’s confirmation, even with LIVE_MODEL=1', () => {
    const result = load(coderOnly, false, false);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toMatch(/confirm-live/);
  });

  it('loads a configuration that never reviews independently with only the coder route', () => {
    const result = load(coderOnly, true, false);
    expect(result.ok).toBe(true);
  });

  it('refuses a run whose review is independent without a reviewer route, naming the variable', () => {
    const result = load(coderOnly, true, true);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toMatch(/REVIEW_MODEL_NAME/);
    expect(result.ok ? '' : result.reason).not.toContain('k2');
  });

  it('refuses a partial reviewer route rather than completing it from the coder', () => {
    const result = load({ ...coderOnly, REVIEW_MODEL_NAME: 'reviewer-model' }, true, false);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toMatch(/REVIEW_MODEL_FAMILY is required/);
  });

  it('refuses a missing budget rather than running unbounded', () => {
    const result = load({ ...withReviewer, LIVE_BUDGET_TOKENS: '' }, true, true);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toMatch(/LIVE_BUDGET_TOKENS is required/);
  });

  it('refuses an empty check list, because a path whose only checks are skipped can never pass', () => {
    const result = load({ ...withReviewer, LIVE_AGENT_CHECKS: '[]' }, true, true);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toMatch(/at least one check/);
  });

  it('builds a run when everything is supplied', () => {
    const root = tempDir('x-');
    const result = loadLiveRun(withReviewer, { root, confirmed: true, needsReviewerRoute: true });
    expect(result.ok).toBe(true);
    expect(result.ok ? result.root : '').toBe(root);
  });
});

describe('the counting transport passes a body through unchanged', () => {
  it('returns the same value the inner transport returned', async () => {
    const counters: CallCounters = { calls: 0, retries: 0, malformedOutputs: 0 };
    const transport = countingTransport(() => Promise.resolve(fakeResponse('hello')), counters);
    const response = await transport('https://api.example.com/x', { method: 'POST', headers: {} });
    await expect(response.json()).resolves.toMatchObject({
      choices: [{ message: { content: 'hello' } }],
    });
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

describe('reasoning tokens are recorded apart from tokensOut (Phase L fix)', () => {
  /** Every reply reports `reasoningTokens` of reasoning beside `completion_tokens`. */
  function reasoningModel(reasoningTokens: number): Transport {
    return (_url, init) => {
      const body = init.body ?? '';
      const content = body.includes('You are the implementation agent')
        ? JSON.stringify({
            summary: 'done',
            files: [{ path: 'src/a.ts', content: 'export const a = 1;\n' }],
          })
        : '1. implement it';
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            choices: [{ message: { content } }],
            usage: {
              prompt_tokens: 10,
              completion_tokens: 5,
              completion_tokens_details: { reasoning_tokens: reasoningTokens },
            },
          }),
        text: () => Promise.resolve(content),
      });
    };
  }

  it('sums the reported reasoning, and still counts it inside tokensOut', async () => {
    const { task } = corpus();
    const record = await run(options({ transport: reasoningModel(30) }), task, configuration('A'));

    // A runs two calls: the plan and the coder's reply, each 5 payload + 30 reasoning tokens.
    expect(record.efficiency.tokensOut).toBe(70);
    expect(record.efficiency.reasoningTokens).toBe(60);
  });

  it('records null when no call reported a breakdown, never a zero', async () => {
    const { task } = corpus();
    const record = await run(options({ transport: fakeModel([]) }), task, configuration('A'));
    expect(record.efficiency.reasoningTokens).toBeNull();
  });
});

describe('a sandbox command the host failed to launch is retried, and only that', () => {
  /** Answers each run with the next exit status of the script (the last one repeats). */
  function scripted(exits: number[], timedOut = false): SandboxRunner & { calls: number } {
    const runner = {
      calls: 0,
      run: (): Promise<SandboxRunResult> => {
        const exitCode = exits[Math.min(runner.calls, exits.length - 1)] ?? 0;
        runner.calls += 1;
        return Promise.resolve({ exitCode, stdout: '', stderr: 'docker', timedOut, durationMs: 1 });
      },
    };
    return runner;
  }
  const request = { image: 'node:20', command: ['node', 'check.mjs'] };
  const noWait = (): Promise<void> => Promise.resolve();

  it('names a host status as a launch failure, and a container status as not', () => {
    const result = (exitCode: number, timedOut = false): SandboxRunResult => ({
      exitCode,
      stdout: '',
      stderr: '',
      timedOut,
      durationMs: 1,
    });
    expect(hostFailedToLaunch(result(3221225794))).toBe(true);
    expect(hostFailedToLaunch(result(-1))).toBe(true);
    for (const exitCode of [0, 1, 2, 125, 137, 255]) {
      expect(hostFailedToLaunch(result(exitCode))).toBe(false);
    }
    expect(hostFailedToLaunch(result(-1, true))).toBe(false);
  });

  it('retries a launch failure until the command runs, and returns what it ran', async () => {
    const inner = scripted([3221225794, 3221225794, 1]);
    const result = await retryHostLaunchFailures(inner, 4, 0, noWait).run(request);
    expect(inner.calls).toBe(3);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('docker');
  });

  it('gives up after the attempts, and says the host failed rather than the code', async () => {
    const inner = scripted([3221225794]);
    const result = await retryHostLaunchFailures(inner, 4, 0, noWait).run(request);
    expect(inner.calls).toBe(4);
    expect(result.exitCode).toBe(3221225794);
    expect(result.stderr).toMatch(
      /^the host failed to launch the sandbox \(exit 3221225794\) on 4 attempts/,
    );
  });

  it('never retries a container that ran and failed, or timed out', async () => {
    const failed = scripted([1]);
    await retryHostLaunchFailures(failed, 4, 0, noWait).run(request);
    expect(failed.calls).toBe(1);
    const timedOut = scripted([-1], true);
    await retryHostLaunchFailures(timedOut, 4, 0, noWait).run(request);
    expect(timedOut.calls).toBe(1);
  });
});

describe('the repository tests are fixed for every configuration', () => {
  /** A coder that writes a test of its own beside the code; every request body is kept. */
  function testWritingModel(bodies: string[]): Transport {
    return (_url, init) => {
      const body = init.body ?? '';
      bodies.push(body);
      const content = body.includes('You are the implementation agent')
        ? JSON.stringify({
            summary: 'done',
            files: [
              { path: 'src/a.ts', content: 'export const a = 1;\n' },
              { path: 'src/a.test.ts', content: 'a test of its own\n' },
            ],
          })
        : '1. implement it';
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            choices: [{ message: { content } }],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
        text: () => Promise.resolve(content),
      });
    };
  }

  it('tells the reduced path the tests are fixed, and drops the test it writes', async () => {
    const { task } = corpus();
    const bodies: string[] = [];
    const settings = options({ transport: testWritingModel(bodies) });
    await run(settings, task, configuration('A'));

    const workspace = workspaceFor(settings.root, task.manifest.id, 'A', 0);
    expect(existsSync(join(workspace, 'src', 'a.ts'))).toBe(true);
    expect(existsSync(join(workspace, 'src', 'a.test.ts'))).toBe(false);
    expect(
      bodies.some((body) => body.includes('test files (*.test.* and *.spec.*) are fixed')),
    ).toBe(true);
  });
});

describe('a during-run check runs in the run’s own workspace (Phase L fix)', () => {
  it('mounts the run’s workspace for the reduced path (B), not the image’s directory', async () => {
    const { root, task } = corpus();
    const runner = new FakeRunner();
    const record = await run(options({ root, runner }), task, configuration('B'));

    expect(record.outcome).toBe('succeeded');
    const workspace = workspaceFor(root, task.manifest.id, 'B', 0);
    const checkRequests = runner.requests.filter((request) => request.image === 'node:20');
    expect(checkRequests.length).toBeGreaterThan(0);
    for (const request of checkRequests) {
      expect(request.workspace).toBe(workspace);
    }
  });

  it('mounts the run’s workspace for the full path’s tester (C), never the scored root', async () => {
    const { root, task } = corpus();
    const runner = new FakeRunner();
    const live = createLiveExecutor(options({ root, runner }));
    const record = await live.executor({
      task,
      configuration: configuration('C'),
      repeat: 0,
      seed: 'test-seed',
      split: 'dev',
    });
    await live.score({ task, record });

    const workspace = workspaceFor(root, task.manifest.id, 'C', 0);
    const scoreDir = scoreDirFor(root, task.manifest.id, 'C', 0);
    const checkRequests = runner.requests.filter((request) => request.image === 'node:20');
    expect(checkRequests.length).toBeGreaterThan(0);
    for (const request of checkRequests) {
      expect(request.workspace).toBe(workspace);
    }
    // The scorer still runs against the rebuilt task layout, not the workspace the agent wrote into.
    const scoreRequest = runner.requests[runner.requests.length - 1];
    expect(scoreRequest?.workspace).toBe(scoreDir);
  });
});

describe('truncation, JSON mode and a reason that is never empty (Phase L)', () => {
  /** Answers the coder instruction with a JSON object sliced mid-string, and says it was truncated. */
  function truncatedModel(): Transport {
    return (_url, init) => {
      const body = init.body ?? '';
      if (body.includes('You are the implementation agent')) {
        return Promise.resolve(
          fakeResponse(
            '{"summary": "done", "files": [{"path": "src/a.ts", "content": "export const a = 1;\n',
            200,
            'length',
          ),
        );
      }
      return Promise.resolve(fakeResponse('1. implement it'));
    };
  }

  /** Answers the coder instruction with nothing at all. */
  function emptyCoderModel(): Transport {
    return (_url, init) => {
      const body = init.body ?? '';
      return Promise.resolve(
        fakeResponse(body.includes('You are the implementation agent') ? '' : '1. implement it'),
      );
    };
  }

  /** Answers the coder instruction with prose that carries no JSON object. */
  function proseCoderModel(): Transport {
    return (_url, init) => {
      const body = init.body ?? '';
      return Promise.resolve(
        fakeResponse(
          body.includes('You are the implementation agent')
            ? 'I will write the code now'
            : '1. implement it',
        ),
      );
    };
  }

  class RejectingRunner implements SandboxRunner {
    run(): Promise<SandboxRunResult> {
      return Promise.reject(new Error(''));
    }
  }

  it('reports a truncated coder reply as truncated, never as a malformed reply', async () => {
    const { task } = corpus();
    const record = await run(options({ transport: truncatedModel() }), task, configuration('A'));

    expect(record.outcome).toBe('failed');
    expect(record.nullReason).toMatch(/truncated \(finish_reason: length\)/);
    expect(record.nullReason).not.toMatch(/Unterminated/);
  });

  it('reports an empty coder reply as empty, not truncated', async () => {
    const { task } = corpus();
    const record = await run(options({ transport: emptyCoderModel() }), task, configuration('A'));

    expect(record.outcome).toBe('failed');
    expect(record.nullReason).toMatch(/the coder returned empty content/);
    expect(record.nullReason).not.toMatch(/truncated/);
  });

  it('still reports a prose reply as carrying no JSON object', async () => {
    const { task } = corpus();
    const record = await run(options({ transport: proseCoderModel() }), task, configuration('A'));

    expect(record.outcome).toBe('failed');
    expect(record.nullReason).toMatch(/returned no JSON object/);
  });

  it('opts the coder into JSON mode and leaves the plan call alone', async () => {
    const { task } = corpus();
    const seen: Seen[] = [];
    await run(options({ transport: fakeModel(seen) }), task, configuration('A'));

    const codeRequests = seen.filter((request) =>
      request.body.includes('You are the implementation agent'),
    );
    const planRequests = seen.filter((request) =>
      request.body.includes('Decompose this specification'),
    );
    expect(codeRequests.length).toBeGreaterThan(0);
    expect(planRequests.length).toBeGreaterThan(0);
    for (const request of codeRequests) {
      expect(request.body).toContain('"response_format":{"type":"json_object"}');
    }
    for (const request of planRequests) {
      expect(request.body).not.toContain('response_format');
    }
  });

  it('never records an empty nullReason, even when the failure carries no message', async () => {
    const { task } = corpus();
    const record = await run(
      options({ runner: new RejectingRunner(), transport: fakeModel([]) }),
      task,
      configuration('B'),
    );

    expect(record.outcome).toBe('failed');
    expect(record.nullReason).not.toBeNull();
    expect(record.nullReason ?? '').not.toBe('');
    expect(record.nullReason).toMatch(/without a message/);
  });

  it('refuses a LIVE_AGENT_MAX_TOKENS that is not a positive integer, and defaults it when unset', () => {
    const coderOnlyEnv: NodeJS.ProcessEnv = {
      LIVE_MODEL: '1',
      MODEL_API_KEY: 'k',
      MODEL_BASE_URL: 'https://api.commandcode.ai/provider',
      MODEL_NAME: 'coder-model',
      MODEL_PROVIDER: 'openai',
      MODEL_FAMILY: 'family-coder',
      MODEL_PRICE_IN: '0.15',
      MODEL_PRICE_OUT: '0.6',
      LIVE_AGENT_IMAGE: 'node:20',
      LIVE_AGENT_CHECKS: '[["pnpm","build"]]',
      LIVE_ACCEPTANCE_COMMAND: '["node","/opt/acceptance/run.mjs"]',
      LIVE_BUDGET_TOKENS: '1000000',
      LIVE_BUDGET_CAP_USD: '10',
    };
    const load = (env: NodeJS.ProcessEnv): LiveLoadResult =>
      loadLiveRun(env, {
        root: tempDir('max-tokens-'),
        confirmed: true,
        needsReviewerRoute: false,
      });

    for (const value of ['0', '-1', '1.5', 'x']) {
      const result = load({ ...coderOnlyEnv, LIVE_AGENT_MAX_TOKENS: value });
      expect(result.ok).toBe(false);
      expect(result.ok ? '' : result.reason).toMatch(
        /LIVE_AGENT_MAX_TOKENS must be an integer >= 1/,
      );
    }

    // An unset variable is not an error: the documented default applies.
    expect(load({ ...coderOnlyEnv, LIVE_AGENT_MAX_TOKENS: '' }).ok).toBe(true);
    expect(load(coderOnlyEnv).ok).toBe(true);

    // The request timeout is read the same way, so it can grow with the token ceiling.
    for (const value of ['0', '-1', '1.5', 'x']) {
      const result = load({ ...coderOnlyEnv, LIVE_REQUEST_TIMEOUT_MS: value });
      expect(result.ok ? '' : result.reason).toMatch(
        /LIVE_REQUEST_TIMEOUT_MS must be an integer >= 1/,
      );
    }
    const parts = (env: NodeJS.ProcessEnv): number =>
      liveRunParts(env, { needsReviewerRoute: false }).requestTimeoutMs;
    expect(parts(coderOnlyEnv)).toBe(LIVE_REQUEST_TIMEOUT_MS);
    expect(parts({ ...coderOnlyEnv, LIVE_REQUEST_TIMEOUT_MS: '600000' })).toBe(600_000);
  });
});

describe('a reply cut off at the ceiling is retried once at twice the ceiling (Phase L fix)', () => {
  /** The coder's reply is truncated for its first `truncated` calls, then whole. */
  function truncatingModel(seen: Seen[], truncated: number): Transport {
    let codeCalls = 0;
    return (url, init) => {
      const body = init.body ?? '';
      seen.push({ url, body });
      if (body.includes('You are the implementation agent')) {
        codeCalls += 1;
        if (codeCalls <= truncated) {
          return Promise.resolve(
            fakeResponse(
              '{"summary": "done", "files": [{"path": "src/a.ts", "content": "x',
              200,
              'length',
            ),
          );
        }
        return Promise.resolve(
          fakeResponse(
            JSON.stringify({
              summary: 'done',
              files: [{ path: 'src/a.ts', content: 'export const a = 1;\n' }],
            }),
          ),
        );
      }
      return Promise.resolve(fakeResponse('1. implement it'));
    };
  }

  it('retries once with the ceiling doubled and counts the retry, then succeeds', async () => {
    const { task } = corpus();
    const seen: Seen[] = [];
    const record = await run(
      options({ transport: truncatingModel(seen, 1) }),
      task,
      configuration('A'),
    );

    expect(record.outcome).toBe('succeeded');
    expect(record.retries).toBe(1);
    const codeBodies = seen.filter((request) =>
      request.body.includes('You are the implementation agent'),
    );
    expect(codeBodies).toHaveLength(2);
    // The first call uses the configured ceiling; the retry doubles it.
    expect(codeBodies[0]?.body).toContain('"max_tokens":32768');
    expect(codeBodies[1]?.body).toContain('"max_tokens":65536');
  });

  it('gives up after one retry: a second truncation is a reported failure, not another attempt', async () => {
    const { task } = corpus();
    const seen: Seen[] = [];
    const record = await run(
      options({ transport: truncatingModel(seen, 2) }),
      task,
      configuration('A'),
    );

    expect(record.outcome).toBe('failed');
    expect(record.retries).toBe(1);
    expect(record.nullReason).toMatch(/truncated \(finish_reason: length\)/);
    expect(
      seen.filter((request) => request.body.includes('You are the implementation agent')),
    ).toHaveLength(2);
  });

  it('does not retry a reply that was not truncated', async () => {
    const { task } = corpus();
    const record = await run(options({ transport: fakeModel([]) }), task, configuration('A'));
    expect(record.retries).toBe(0);
  });
});

describe('wall-clock per stage, so a stopped run says where its time went', () => {
  /** A clock that advances 1000 ms per read: exact durations, and no dependence on machine load. */
  function tickingClock(): () => number {
    let at = 0;
    return () => {
      at += 1000;
      return at;
    };
  }

  /** Answers the coder instruction with prose that carries no JSON object, so the code stage stops. */
  function proseCoder(): Transport {
    return (_url, init) => {
      const body = init.body ?? '';
      return Promise.resolve(
        fakeResponse(
          body.includes('You are the implementation agent')
            ? 'I will write the code now'
            : '1. implement it',
        ),
      );
    };
  }

  it('measures every stage the configuration ran, and leaves a stage it never reaches absent', async () => {
    const { task } = corpus();
    const record = await run(options({ now: tickingClock() }), task, configuration('B'));

    expect(record.outcome).toBe('succeeded');
    expect(record.stageWallClockMs.plan).not.toBeNull();
    expect(record.stageWallClockMs.code).not.toBeNull();
    expect(record.stageWallClockMs.test).not.toBeNull();
    // B never reviews. Absent, not instant — a zero here would claim a review that took no time.
    expect(record.stageWallClockMs.review).toBeNull();
  });

  it('leaves A’s test stage absent, because A runs no check at all', async () => {
    const { task } = corpus();
    const record = await run(options({ now: tickingClock() }), task, configuration('A'));

    expect(record.outcome).toBe('succeeded');
    expect(record.stageWallClockMs.plan).not.toBeNull();
    expect(record.stageWallClockMs.code).not.toBeNull();
    expect(record.stageWallClockMs.test).toBeNull();
    expect(record.stageWallClockMs.review).toBeNull();
  });

  it('names the stage a failed run stopped in, so "the budget ran out" is answered with where', async () => {
    const { task } = corpus();
    const record = await run(
      options({ transport: proseCoder(), now: tickingClock() }),
      task,
      configuration('A'),
    );

    expect(record.outcome).toBe('failed');
    expect(record.nullReason).toContain('no JSON object');
    expect(record.nullReason).toContain("stopped in stage 'code'");
    expect(record.nullReason).toContain('test did not run');
    // The stage that threw before it finished is still measured: that number is the whole point.
    expect(record.stageWallClockMs.code).not.toBeNull();
  });

  it('fills a stage that threw before it finished rather than reporting it as absent', async () => {
    const { task } = corpus();
    const record = await run(
      options({ now: tickingClock(), runner: new FakeRunner(() => 2) }),
      task,
      configuration('B'),
    );

    expect(record.outcome).toBe('failed');
    expect(record.nullReason).toContain("stopped in stage 'test'");
    expect(record.stageWallClockMs.test).not.toBeNull();
    expect(record.stageWallClockMs.plan).not.toBeNull();
  });
});

describe('the acceptance run has a stated ceiling, and a timeout fails closed', () => {
  /**
   * A container killed by the harness's own timer: it reports exit code 0 *and* `timedOut`, which is
   * exactly the pair a bare `exitCode === 0` check would read as a pass.
   */
  class TimingOutRunner implements SandboxRunner {
    readonly requests: SandboxRunRequest[] = [];

    run(request: SandboxRunRequest): Promise<SandboxRunResult> {
      this.requests.push(request);
      return Promise.resolve({
        exitCode: 0,
        stdout: 'a partial report',
        stderr: '',
        timedOut: true,
        durationMs: 1,
      });
    }
  }

  it('passes the ceiling to the runner and reports a timeout as a failure that names it', async () => {
    const { task } = corpus();
    const runner = new TimingOutRunner();
    const settings = options({ runner, acceptanceTimeoutMs: 1_234 });
    const run_ = createLiveExecutor(settings);
    const record = await run(settings, task, configuration('C'));
    const score = await run_.score({ task, record });

    expect(score.passed).toBe(false);
    expect(score.skipped).toBe(false);
    expect(score.detail).toContain('timed out after 1234 ms');
    expect(score.detail).not.toContain('acceptance passed');
    const request = runner.requests[runner.requests.length - 1];
    expect(request?.timeoutMs).toBe(1_234);
  });

  it('states its own default rather than inheriting the runner’s', async () => {
    const { task } = corpus();
    const runner = new TimingOutRunner();
    const settings = options({ runner });
    const record = await run(settings, task, configuration('C'));
    await createLiveExecutor(settings).score({ task, record });

    const request = runner.requests[runner.requests.length - 1];
    expect(request?.timeoutMs).toBe(ACCEPTANCE_TIMEOUT_MS);
  });
});

describe('a run cannot reach the network by accident', () => {
  it('refuses a run with no injected transport unless the real network was explicitly allowed', async () => {
    const { task } = corpus();
    // No `transport` and no `allowRealNetwork`: the executor must refuse before any call rather than
    // silently falling back to the real network transport.
    const { transport: _injected, ...withoutTransport } = options();
    void _injected;
    await expect(run(withoutTransport, task, configuration('A'))).rejects.toThrow(
      /no transport was injected/,
    );
  });
});

/** Rules for the tests: a repository with no tests of its own is reviewed, as the fixture corpus's is. */
const ROUTER_RULES: RouterRules = {
  version: 'router@test',
  reviewedOnRisk: ['removes-safeguard', 'security', 'data-deletion', 'conflicts-rule-doc'],
  reviewedAmbiguity: 3,
  clarifyAmbiguity: 2,
  reviewedWithoutTests: true,
  escalateUntestedPass: true,
  checkedImpactFiles: 4,
  checkedLines: 2000,
  checkedInterfaces: 3,
};

describe('configuration D runs the adaptive agent path', () => {
  it('is refused without router rules, before a single call', async () => {
    const seen: Seen[] = [];
    const { task } = corpus();
    await expect(
      run(options({ transport: fakeModel(seen) }), task, configuration('D')),
    ).rejects.toThrow(/adaptive orchestration needs router rules — set LIVE_ROUTER_RULES/);
    expect(seen).toHaveLength(0);
  });

  it('routes the task, records the route, and is hashed apart from C', async () => {
    const { task } = corpus();
    const d = await run(options({ router: ROUTER_RULES }), task, configuration('D'));
    expect(d.outcome).toBe('succeeded');
    expect(d.path).toMatchObject({
      routerVersion: 'router@test',
      strategy: 'reviewed',
      finalStrategy: 'reviewed',
      contextPolicy: 'adaptive',
      reviewed: true,
      escalations: 0,
      stopReason: null,
      // Why, not only where: the fixture repository has no tests of its own.
      routeReasons: [expect.stringMatching(/no tests of its own/)],
      escalationTrail: [],
    });
    expect(d.path?.profile).toMatchObject({ hasVisibleTests: false, riskFlags: [] });
    const c = await run(options(), task, configuration('C'));
    expect(c.path).toMatchObject({
      routerVersion: null,
      strategy: null,
      contextPolicy: 'fixed',
      reviewed: true,
      routeReasons: [],
      profile: null,
      escalationTrail: [],
      planCritique: null,
    });
    expect(d.promptHash).not.toBe(c.promptHash);
    expect(d.policyHash).not.toBe(c.policyHash);
    const a = await run(options(), task, configuration('A'));
    expect(a.path).toBeUndefined();
  });

  it('keeps the runtime’s outcome record for C and D, unjudged until the run is scored', async () => {
    const { task } = corpus();
    const d = await run(options({ router: ROUTER_RULES }), task, configuration('D'));
    expect(d.outcomeRecord).toMatchObject({
      routerVersion: 'router@test',
      contextPolicy: 'adaptive',
      finalStrategy: 'reviewed',
      outcome: 'succeeded',
      correct: null,
      failureCause: null,
      split: 'dev',
      reviewed: true,
    });
    expect(d.outcomeRecord?.decision.strategy).toBe('reviewed');
    expect(d.outcomeRecord?.stagesRun).toContain('review');
    // C profiles nothing itself; its record carries the task as the router would see it before a plan.
    const c = await run(options(), task, configuration('C'));
    expect(c.outcomeRecord).toMatchObject({ routerVersion: 'fixed', finalStrategy: 'reviewed', correct: null });
    expect(c.outcomeRecord?.profile).toEqual(snapshotProfile(task, readFileSync(join(task.dir, task.manifest.spec), 'utf8')));
    const a = await run(options(), task, configuration('A'));
    expect(a.outcomeRecord).toBeUndefined();
  });

  it('leaves A, B and C hashed exactly as the frozen build hashed them', async () => {
    const { task } = corpus();
    for (const id of ['A', 'B', 'C'] as const) {
      const record = await run(options(), task, configuration(id));
      expect(record.promptHash, id).toBe(
        sha256(`${LIVE_PROMPT_VERSIONS.join('|')}|${id}`).slice(0, 16),
      );
      expect(record.policyHash, id).toBe(sha256(`gate=${id === 'C' ? 'on' : 'off'}`).slice(0, 16));
    }
  });

  it('refuses the learned-router ablation without a learned table', async () => {
    const { task } = corpus();
    await expect(
      run(options({ router: ROUTER_RULES }), task, configuration('D', ['learned-router'])),
    ).rejects.toThrow(/learned-router needs LIVE_LEARNED_ROUTER/);
  });
});

describe('a model is priced at zero only when the owner opted in and the provider marks it free', () => {
  const free: NodeJS.ProcessEnv = {
    MODEL_API_KEY: 'k',
    MODEL_BASE_URL: 'https://api.commandcode.ai/provider',
    MODEL_PROVIDER: 'openai',
    MODEL_FAMILY: 'minimax',
    MODEL_PRICE_IN: '0',
    MODEL_PRICE_OUT: '0',
  };

  it('accepts a zero rate for an id marked free, with the opt-in', () => {
    const coder = liveRouteFrom(
      { ...free, MODEL_NAME: 'minimax/minimax-m3.1-flash:free', LIVE_ALLOW_FREE_MODELS: '1' },
      'MODEL_',
    );
    expect([coder.inputPerMillion, coder.outputPerMillion]).toEqual([0, 0]);
    const reviewer = liveRouteFrom(
      { ...free, MODEL_NAME: 'poolside/laguna-s-2.1-free', LIVE_ALLOW_FREE_MODELS: '1' },
      'MODEL_',
    );
    expect(reviewer.inputPerMillion).toBe(0);
  });

  it('refuses a zero rate without the opt-in, or for the paid twin of a free model', () => {
    expect(() =>
      liveRouteFrom({ ...free, MODEL_NAME: 'minimax/minimax-m3.1-flash:free' }, 'MODEL_'),
    ).toThrow(/LIVE_ALLOW_FREE_MODELS=1/);
    expect(() =>
      liveRouteFrom(
        { ...free, MODEL_NAME: 'minimax/minimax-m3.1-flash', LIVE_ALLOW_FREE_MODELS: '1' },
        'MODEL_',
      ),
    ).toThrow(/an id the provider marks free/);
    expect(() =>
      liveRouteFrom(
        { ...free, MODEL_NAME: 'x/y:free', MODEL_PRICE_IN: '-1', LIVE_ALLOW_FREE_MODELS: '1' },
        'MODEL_',
      ),
    ).toThrow(/MODEL_PRICE_IN must be a positive number/);
  });
});

describe('a route streams its completions only when asked', () => {
  const route: NodeJS.ProcessEnv = {
    MODEL_API_KEY: 'k',
    MODEL_BASE_URL: 'https://api.example.test',
    MODEL_PROVIDER: 'openai',
    MODEL_NAME: 'gpt-x',
    MODEL_FAMILY: 'x',
    MODEL_PRICE_IN: '1',
    MODEL_PRICE_OUT: '2',
  };

  it('passes a streamed reply through the counting and recording transports to the adapter, and records it', async () => {
    const encoder = new TextEncoder();
    async function* sse(): AsyncGenerator<Uint8Array> {
      await Promise.resolve();
      yield encoder.encode('data: {"choices":[{"delta":{"content":"Hi"},"finish_reason":"stop"}]}\n\n');
      yield encoder.encode('data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1}}\n\ndata: [DONE]\n\n');
    }
    const inner: Transport = () =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.reject(new Error('streamed')),
        text: () => Promise.reject(new Error('streamed')),
        body: sse(),
      });
    const entries: TranscriptEntry[] = [];
    const counters = { calls: 0, retries: 0, malformedOutputs: 0 };
    // The order the live executor wraps them in: counting outside, recording inside.
    const transport = countingTransport(recordingTransport(inner, entries, () => 0), counters);
    const adapter = new OpenAiAdapter({ apiKey: 'k', transport });
    const events: unknown[] = [];
    for await (const event of adapter.stream({ model: 'm', prompt: 'p' })) {
      events.push(event);
    }
    expect(events).toEqual([
      { type: 'text', text: 'Hi' },
      expect.objectContaining({ type: 'done', tokensIn: 3, tokensOut: 1, finishReason: 'stop' }),
    ]);
    expect(String(entries[0]?.reply)).toContain('data: [DONE]');
    expect(counters.calls).toBe(1);
  });

  it('streams with <prefix>STREAM=1, not without it, and refuses any other value', () => {
    expect(liveRouteFrom({ ...route, MODEL_STREAM: '1' }, 'MODEL_').stream).toBe(true);
    expect(liveRouteFrom(route, 'MODEL_')).not.toHaveProperty('stream');
    expect(() => liveRouteFrom({ ...route, MODEL_STREAM: 'yes' }, 'MODEL_')).toThrow(/MODEL_STREAM must be 1 or unset/);
  });

  it('reads <prefix>REASONING_EFFORT as low, medium or high, sends none when unset, and refuses anything else', () => {
    expect(liveRouteFrom({ ...route, MODEL_REASONING_EFFORT: 'low' }, 'MODEL_').reasoningEffort).toBe('low');
    expect(liveRouteFrom(route, 'MODEL_')).not.toHaveProperty('reasoningEffort');
    expect(() => liveRouteFrom({ ...route, MODEL_REASONING_EFFORT: 'minimal' }, 'MODEL_')).toThrow(
      /MODEL_REASONING_EFFORT must be one of low, medium, high, or unset/,
    );
  });

  it('sends the route’s reasoning effort on the coder’s calls, and names it on the record', async () => {
    const { task } = corpus();
    const seen: Seen[] = [];
    const record = await run(
      options({ coder: { ...CODER, reasoningEffort: 'low' }, transport: fakeModel(seen) }),
      task,
      configuration('A'),
    );
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((entry) => (JSON.parse(entry.body) as { reasoning_effort?: string }).reasoning_effort === 'low')).toBe(
      true,
    );
    expect(record.producer).toEqual({ ...record.producer, reasoningEffort: 'low' });
    const plain = await run(options(), task, configuration('A'));
    expect(plain.producer).not.toHaveProperty('reasoningEffort');
  });
});

describe('router files', () => {
  it('reads LIVE_ROUTER_RULES whole, and refuses a file that is not complete rules', () => {
    const dir = tempDir('buildasaas-router-');
    writeFileSync(join(dir, 'rules.json'), JSON.stringify(ROUTER_RULES), 'utf8');
    expect(loadRouter({ LIVE_ROUTER_RULES: join(dir, 'rules.json') }).router).toEqual(ROUTER_RULES);
    writeFileSync(join(dir, 'partial.json'), JSON.stringify({ version: 'x' }), 'utf8');
    expect(() => loadRouter({ LIVE_ROUTER_RULES: join(dir, 'partial.json') })).toThrow(
      /reviewedOnRisk/,
    );
    expect(() => loadRouter({ LIVE_ROUTER_RULES: join(dir, 'missing.json') })).toThrow(
      /not a readable JSON file/,
    );
    expect(loadRouter({})).toEqual({});
  });

  it('holds router@1 as the runtime’s own rules, and router@0-dev as complete rules', () => {
    const routers = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'routers');
    expect(loadRouter({ LIVE_ROUTER_RULES: join(routers, 'router-1.json') }).router).toEqual(
      ROUTER_V1,
    );
    expect(
      loadRouter({ LIVE_ROUTER_RULES: join(routers, 'router-0-dev.json') }).router?.version,
    ).toBe('router@0-dev');
  });

  it('holds router@2 as the runtime’s own rules, and it is router@1 plus the untested-pass climb', () => {
    const routers = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'routers');
    // `toEqual` ignores key order, so this compares the rules by value, not by how a JSON file happened
    // to order its fields.
    expect(loadRouter({ LIVE_ROUTER_RULES: join(routers, 'router-2.json') }).router).toEqual(ROUTER_V2);
    // Value-for-value router@1 apart from its version and the one field the dev failures justified. A
    // silent edit to any other threshold would make router@2 a different router than this describes.
    expect({ ...ROUTER_V2, version: ROUTER_V1.version, escalateUntestedPass: false }).toEqual(ROUTER_V1);
    expect(ROUTER_V1.escalateUntestedPass).toBe(false);
  });
});

describe('configuration E', () => {
  it('completes a single coding agent only after the mandatory final audit approves', async () => {
    const { task } = corpus();
    const seen: Seen[] = [];
    const transport: Transport = (url, init) => {
      const body = init.body ?? '';
      seen.push({ url, body });
      const content = body.includes('You are the final auditor')
        ? auditReply('APPROVE')
        : body.includes('You are the implementation agent')
          ? JSON.stringify({
              summary: 'done',
              files: [{ path: 'src/a.ts', content: 'export const a = 1;\n' }],
              done: true,
            })
          : '1. implement it';
      return Promise.resolve(fakeResponse(content));
    };
    const settings = options({ transport });
    const record = await run(settings, task, configuration('E'));

    expect(record.outcome).toBe('succeeded');
    expect(record.finalAudit).toMatchObject({
      status: 'succeeded',
      audits: 1,
      finalVerdict: 'APPROVE',
      checks: 1,
      policyDenied: 0,
    });
    expect(seen.filter((request) => request.body.includes('You are the final auditor'))).toHaveLength(1);
    // One coding agent: no reviewer prompt is ever sent.
    expect(seen.some((request) => request.body.includes('You are the reviewer'))).toBe(false);
    const historyPath = join(
      workspaceFor(settings.root, task.manifest.id, 'E', 0),
      '..',
      AUDIT_HISTORY_FILE,
    );
    const entries = readFileSync(historyPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { verdict: string });
    expect(entries).toHaveLength(1);
    expect(entries[0]?.verdict).toBe('APPROVE');
  });

  it('never accepts an exhausted budget: a rejected audit ends unresolved', async () => {
    const { task } = corpus();
    const transport: Transport = (_url, init) => {
      const body = init.body ?? '';
      const content = body.includes('You are the final auditor')
        ? auditReply('REJECT')
        : body.includes('You are the implementation agent')
          ? JSON.stringify({
              summary: 'still wrong',
              files: [{ path: 'src/a.ts', content: 'export const a = 2;\n' }],
              done: true,
            })
          : '1. implement it';
      return Promise.resolve(fakeResponse(content));
    };
    const record = await run(options({ transport }), task, configuration('E'));

    expect(record.outcome).toBe('unresolved');
    expect(record.finalAudit).toMatchObject({
      status: 'unresolved',
      audits: 2,
      finalVerdict: 'REJECT',
    });
    expect(record.nullReason).toContain('exhausted');
  });
});

describe('configuration F', () => {
  it('runs the coding loop without a final auditor', async () => {
    const { task } = corpus();
    const seen: Seen[] = [];
    const transport: Transport = (url, init) => {
      const body = init.body ?? '';
      seen.push({ url, body });
      const content = body.includes('You are the implementation agent')
        ? JSON.stringify({ summary: 'done', files: [{ path: 'src/a.ts', content: 'export const a = 1;\n' }], done: true })
        : '1. implement it';
      return Promise.resolve(fakeResponse(content));
    };
    const record = await run(options({ transport }), task, configuration('F'));
    expect(record.outcome).toBe('succeeded');
    expect(record.finalAudit).toBeUndefined();
    expect(seen).toHaveLength(2);
    expect(seen.some((request) => request.body.includes('You are the final auditor'))).toBe(false);
  });
});

/** The evidence references G supplies for the live fixture: one real check, named by position. */
const G_AUDIT_REFS: Readonly<Record<string, string>> = {
  'acceptance-criteria': 'spec',
  'changed-files-and-scope': 'file:src/a.ts',
  'test-evidence': 'check:check-1',
  'behavior-and-edge-cases': 'check:check-1',
  'compile-lint-regression': 'check:check-1',
  'final-state': 'final-state',
  'failure-and-security': 'policy',
  'backward-compatibility': 'diff',
  'privacy-and-secrets': 'secrets',
  'incomplete-work-and-risks': 'final-state',
};

function gAuditReply(verdict: 'APPROVE' | 'REJECT'): string {
  return JSON.stringify({
    verdict,
    answers: AUDIT_QUESTION_IDS.map((id) => ({
      question: id,
      answer: 'the criterion is met by the cited evidence',
      evidence: [G_AUDIT_REFS[id] ?? 'spec'],
      applicable: true,
      reason: null,
    })),
    feedback: verdict === 'REJECT' ? ['the change still fails the build check'] : [],
  });
}

/** The D path's prompts, plus the final auditor, answered deterministically. */
function gTransport(seen: Seen[], verdict: 'APPROVE' | 'REJECT' = 'APPROVE'): Transport {
  return (url, init) => {
    const body = init.body ?? '';
    seen.push({ url, body });
    const content = body.includes('You are the final auditor')
      ? gAuditReply(verdict)
      : body.includes('You are the implementation agent')
        ? JSON.stringify({
            summary: 'done',
            files: [{ path: 'src/a.ts', content: 'export const a = 1;\n' }],
          })
        : body.includes('You are the reviewer')
          ? JSON.stringify({ accepted: true, findings: [] })
          : body.includes('You are the plan reviewer')
            ? JSON.stringify({ findings: [] })
            : '1. implement it';
    return Promise.resolve(fakeResponse(content));
  };
}

function auditHistoryLines(settings: LiveExecutorOptions, task: Task, configurationId: 'G'): string[] {
  const path = join(settings.root, 'runs', runKey(task.manifest.id, configurationId, 0), AUDIT_HISTORY_FILE);
  return readFileSync(path, 'utf8').trim().split('\n').filter((line) => line !== '');
}

describe('configuration G runs D then the mandatory final audit', () => {
  it('completes only after the audit approves, and records the durable audit history', async () => {
    const { task } = corpus();
    const seen: Seen[] = [];
    const settings = options({ transport: gTransport(seen), router: ROUTER_RULES });
    const record = await run(settings, task, configuration('G'));

    expect(record.outcome).toBe('succeeded');
    expect(record.finalAudit).toMatchObject({
      status: 'succeeded',
      attempts: 1,
      audits: 1,
      finalVerdict: 'APPROVE',
      historyFile: AUDIT_HISTORY_FILE,
      checks: 1,
      policyDenied: 0,
    });
    expect(record.audit.eventsRecorded).toBe(record.audit.eventsExpected);
    expect(record.audit.eventsExpected).toBe(1);
    expect(record.path).toMatchObject({ routerVersion: 'router@test', reviewed: true });
    expect(record.stageWallClockMs.review).not.toBeNull();
    expect(seen.some((request) => request.body.includes('You are the final auditor'))).toBe(true);
    expect(seen.some((request) => request.body.includes('You are the reviewer'))).toBe(true);

    const history = auditHistoryLines(settings, task, 'G');
    expect(history).toHaveLength(1);
    expect(JSON.parse(history[0] ?? '{}')).toMatchObject({ verdict: 'APPROVE', malformed: false });
  });

  it('charges the audit to the same run budget, so G spends more than D for the same task', async () => {
    const { task } = corpus();
    const gSeen: Seen[] = [];
    const dSeen: Seen[] = [];
    const g = await run(
      options({ transport: gTransport(gSeen), router: ROUTER_RULES }),
      task,
      configuration('G'),
    );
    const d = await run(
      options({ transport: gTransport(dSeen), router: ROUTER_RULES }),
      task,
      configuration('D'),
    );
    expect(g.outcome).toBe('succeeded');
    expect(d.outcome).toBe('succeeded');
    expect(d.finalAudit).toBeUndefined();
    expect(g.promptHash).not.toBe(d.promptHash);
    // The audit call is priced by the gateway and lands in the same ledger: the gate is not free.
    expect(g.efficiency.costUsd).toBeGreaterThan(d.efficiency.costUsd);
    expect(g.efficiency.tokensIn + g.efficiency.tokensOut).toBeGreaterThan(
      d.efficiency.tokensIn + d.efficiency.tokensOut,
    );
  });

  it('ends unresolved, never succeeded, when the audit keeps rejecting', async () => {
    const { task } = corpus();
    const seen: Seen[] = [];
    const settings = options({ transport: gTransport(seen, 'REJECT'), router: ROUTER_RULES });
    const record = await run(settings, task, configuration('G'));

    expect(record.outcome).toBe('unresolved');
    expect(record.finalAudit).toMatchObject({
      status: 'unresolved',
      attempts: 2,
      audits: 2,
      finalVerdict: 'REJECT',
    });
    expect(record.audit).toEqual({ eventsRecorded: 2, eventsExpected: 2 });
    expect(record.nullReason).toContain('audit budget');
    expect(auditHistoryLines(settings, task, 'G')).toHaveLength(2);
  });

  it('refuses a same-family auditor and never reaches it', async () => {
    const { task } = corpus();
    const seen: Seen[] = [];
    const record = await run(
      options({
        transport: gTransport(seen),
        router: ROUTER_RULES,
        reviewer: { ...REVIEWER, family: CODER.family },
      }),
      task,
      configuration('G'),
    );
    expect(record.outcome).toBe('unresolved');
    expect(record.finalAudit).toBeUndefined();
    expect(record.nullReason).toMatch(/not independent/);
    expect(seen.some((request) => request.body.includes('You are the final auditor'))).toBe(false);
  });
});
