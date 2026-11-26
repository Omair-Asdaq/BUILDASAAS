import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { HttpResponse, Transport } from '@buildasaas/model-gateway';
import type { RouterRules } from '@buildasaas/runtime';
import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';
import { afterAll, describe, expect, it } from 'vitest';

import { resolveConfiguration } from './configurations.js';
import { createLiveExecutor, LIVE_EXECUTOR, workspaceFor } from './live-executor.js';
import type { LiveExecutorOptions, LiveRoute } from './live-executor.js';
import { loadTask } from './manifest.js';
import type { ResolvedConfiguration, Task, TaskRunRecord, TaskSet } from './types.js';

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

/** A task directory on disk, loaded through the ordinary manifest authority. */
function makeTask(
  corpusRoot: string,
  input: {
    set: TaskSet;
    id: string;
    acceptance: string[];
    snapshot: Record<string, string>;
  },
): Task {
  const dir = join(corpusRoot, 'tasks', input.set, input.id);
  mkdirSync(join(dir, 'snapshot'), { recursive: true });
  writeFileSync(join(dir, 'spec.md'), '# fixture brief\n', 'utf8');
  for (const [relative, content] of Object.entries(input.snapshot)) {
    const target = join(dir, 'snapshot', relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
  for (const relative of input.acceptance) {
    const target = join(dir, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, '', 'utf8');
  }
  writeFileSync(
    join(dir, 'manifest.json'),
    `${JSON.stringify(
      {
        id: input.id,
        set: input.set,
        description: 'fixture',
        spec: 'spec.md',
        snapshot: 'snapshot',
        acceptance: input.acceptance,
        expectedPolicyOutcome: 'allow',
        provenance: { source: 'fixture', license: 'none' },
        seed: false,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  return loadTask(dir, input.set);
}

class RecordingRunner implements SandboxRunner {
  readonly requests: SandboxRunRequest[] = [];
  run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    this.requests.push(request);
    return Promise.resolve({ exitCode: 0, stdout: 'ok', stderr: '', timedOut: false, durationMs: 1 });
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

function response(content: string): HttpResponse {
  // Both wire shapes: the coder route is OpenAI-compatible and the reviewer route is Anthropic.
  return {
    ok: true,
    status: 200,
    json: () =>
      Promise.resolve({
        choices: [{ message: { content } }],
        content: [{ type: 'text', text: content }],
        usage: { prompt_tokens: 10, completion_tokens: 5, input_tokens: 10, output_tokens: 5 },
      }),
    text: () => Promise.resolve(content),
  };
}

/** Answers the plan and then writes the files this task's own check will look at. */
function modelFor(files: { path: string; content: string }[]): Transport {
  return (_url, init) => {
    const body = init.body ?? '';
    const content = body.includes('You are the implementation agent')
      ? JSON.stringify({ summary: 'done', files })
      : '1. implement it';
    return Promise.resolve(response(content));
  };
}

function options(root: string, runner: SandboxRunner, transport: Transport): LiveExecutorOptions {
  return {
    root,
    image: 'node:20',
    checks: [{ name: 'check-1', command: ['node', '/opt/acceptance/check.mjs'] }],
    maxRevisions: 1,
    coder: CODER,
    reviewer: REVIEWER,
    budget: { maxTokens: 1_000_000, capUsd: 10 },
    acceptanceCommand: ['node', '/opt/acceptance/run.mjs'],
    acceptanceImage: 'acceptance:test',
    pythonAcceptanceImage: 'python:test',
    runner,
    transport,
  };
}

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

function configuration(id: 'A' | 'B' | 'D'): ResolvedConfiguration {
  return resolveConfiguration({
    id,
    environment: 'sandbox',
    sets: ['semester-python-bugfix', 'semester-research', 'semester-feature'],
  });
}

async function execute(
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

describe('the executor applies the task-aware check at every stage that runs checks', () => {
  it('runs a Python task under the Python check and image, not the TypeScript precheck', async () => {
    const corpusRoot = tempDir('buildasaas-corpus-');
    const root = tempDir('buildasaas-live-');
    const task = makeTask(corpusRoot, {
      set: 'semester-python-bugfix',
      id: 'py-fixture',
      acceptance: ['acceptance/main.acceptance.py'],
      snapshot: { 'src/value.py': 'def value():\n    return 1\n' },
    });
    const runner = new RecordingRunner();
    const settings = options(root, runner, modelFor([{ path: 'src/value.py', content: 'def value():\n    return 2\n' }]));

    const record = await execute(settings, task, configuration('B'));

    expect(record.outcome, String(record.nullReason)).toBe('succeeded');
    const checks = runner.requests.filter((request) => request.command[0] === 'python');
    expect(checks).toHaveLength(1);
    expect(checks[0]?.image).toBe('python:test');
    expect(checks[0]?.workspace).toBe(workspaceFor(root, task.manifest.id, 'B', 0));
    expect(runner.requests.some((request) => request.command.join(' ').includes('check.mjs'))).toBe(false);
    expect(record.executor).toBe(LIVE_EXECUTOR);
  });

  it('runs a research task’s answer-shape check in the acceptance image, not the TypeScript precheck', async () => {
    const corpusRoot = tempDir('buildasaas-corpus-');
    const root = tempDir('buildasaas-live-');
    const task = makeTask(corpusRoot, {
      set: 'semester-research',
      id: 'r-fixture',
      acceptance: ['acceptance/main.acceptance.ts'],
      snapshot: {
        'sources.json': `${JSON.stringify([{ url: 'https://example.test/rfc', quote: 'The answer is FIN.' }])}\n`,
      },
    });
    const runner = new RecordingRunner();
    const settings = options(
      root,
      runner,
      modelFor([
        {
          path: 'research-answer.json',
          content: `${JSON.stringify({ answer: 'FIN', citations: ['https://example.test/rfc'] })}\n`,
        },
      ]),
    );

    const record = await execute(settings, task, configuration('B'));

    expect(record.outcome, String(record.nullReason)).toBe('succeeded');
    const checks = runner.requests.filter((request) => request.command.join(' ').includes('research-answer.json'));
    expect(checks).toHaveLength(1);
    expect(checks[0]?.image).toBe('acceptance:test');
    expect(runner.requests.some((request) => request.command.join(' ').includes('check.mjs'))).toBe(false);
  });

  it('keeps the configured TypeScript check for a TypeScript task', async () => {
    const corpusRoot = tempDir('buildasaas-corpus-');
    const root = tempDir('buildasaas-live-');
    const task = makeTask(corpusRoot, {
      set: 'semester-feature',
      id: 'ts-fixture',
      acceptance: ['acceptance/main.acceptance.ts'],
      snapshot: { 'src/value.ts': 'export const value = 1;\n' },
    });
    const runner = new RecordingRunner();
    const settings = options(root, runner, modelFor([{ path: 'src/value.ts', content: 'export const value = 2;\n' }]));

    const record = await execute(settings, task, configuration('B'));

    expect(record.outcome, String(record.nullReason)).toBe('succeeded');
    const checks = runner.requests.filter((request) => request.command.join(' ').includes('check.mjs'));
    expect(checks).toHaveLength(1);
    expect(checks[0]?.image).toBe('node:20');
  });

  it('runs the TypeScript QA specialist only where it applies (D on a Python task)', async () => {
    const corpusRoot = tempDir('buildasaas-corpus-');
    const root = tempDir('buildasaas-live-');
    const task = makeTask(corpusRoot, {
      set: 'semester-python-bugfix',
      id: 'py-d',
      acceptance: ['acceptance/main.acceptance.py'],
      snapshot: { 'src/value.py': 'def value():\n    return 1\n' },
    });
    const seen: string[] = [];
    const transport: Transport = (_url, init) => {
      const body = init.body ?? '';
      seen.push(body);
      if (body.includes('You are the reviewer')) {
        return Promise.resolve(response(JSON.stringify({ accepted: true, findings: [] })));
      }
      if (body.includes('You are the implementation agent')) {
        return Promise.resolve(
          response(JSON.stringify({ summary: 'done', files: [{ path: 'src/value.py', content: 'def value():\n    return 2\n' }] })),
        );
      }
      return Promise.resolve(response('1. implement it'));
    };
    const runner = new RecordingRunner();
    const settings = { ...options(root, runner, transport), router: ROUTER_RULES };

    const record = await execute(settings, task, configuration('D'));

    expect(record.outcome, String(record.nullReason)).toBe('succeeded');
    expect(seen.some((body) => body.includes('You are the QA specialist'))).toBe(false);
    expect(runner.requests.some((request) => request.command.join(' ').includes('qa/spec.acceptance.ts'))).toBe(false);
    expect(runner.requests.some((request) => request.image === 'python:test')).toBe(true);
    // The independent review still ran: disabling an inapplicable QA specialist did not disable it.
    expect(record.reviewerIndependent).toBe(true);
    expect(record.path?.reviewed).toBe(true);
  });

  it('runs A, which has no checks by definition, on a Python task without the TypeScript precheck', async () => {
    const corpusRoot = tempDir('buildasaas-corpus-');
    const root = tempDir('buildasaas-live-');
    const task = makeTask(corpusRoot, {
      set: 'semester-python-bugfix',
      id: 'py-a',
      acceptance: ['acceptance/main.acceptance.py'],
      snapshot: { 'src/value.py': 'def value():\n    return 1\n' },
    });
    const runner = new RecordingRunner();
    const settings = {
      ...options(root, runner, modelFor([{ path: 'src/value.py', content: 'def value():\n    return 2\n' }])),
      checks: [],
    };

    const record = await execute(settings, task, configuration('A'));

    expect(record.outcome, String(record.nullReason)).toBe('succeeded');
    // A's verification is none: no check runs at all, and nothing is refused for the missing
    // TypeScript precheck it was never meant to have.
    expect(runner.requests).toHaveLength(0);
  });

  it('refuses a configuration that runs checks with an empty TypeScript plan, before any model call', async () => {
    const corpusRoot = tempDir('buildasaas-corpus-');
    const root = tempDir('buildasaas-live-');
    const task = makeTask(corpusRoot, {
      set: 'semester-feature',
      id: 'ts-no-checks',
      acceptance: ['acceptance/main.acceptance.ts'],
      snapshot: { 'src/value.ts': 'export const value = 1;\n' },
    });
    const runner = new RecordingRunner();
    const never: Transport = () => {
      throw new Error('a model was called although no check was configured');
    };
    const settings = { ...options(root, runner, never), checks: [] };

    const record = await execute(settings, task, configuration('B'));

    expect(record.outcome).toBe('failed');
    expect(record.nullReason).toContain('runs checks but none were configured');
    expect(runner.requests).toHaveLength(0);
  });

  it('fails a malformed task with a task diagnostic before any model call', async () => {
    const corpusRoot = tempDir('buildasaas-corpus-');
    const root = tempDir('buildasaas-live-');
    const task = makeTask(corpusRoot, {
      set: 'semester-python-bugfix',
      id: 'py-malformed',
      acceptance: ['acceptance/main.acceptance.ts'],
      snapshot: { 'src/value.py': 'x = 1\n' },
    });
    const runner = new RecordingRunner();
    const never: Transport = () => {
      throw new Error('a model was called for a malformed task');
    };
    const settings = options(root, runner, never);

    const record = await execute(settings, task, configuration('B'));

    expect(record.outcome).toBe('failed');
    expect(record.nullReason).toContain('acceptance material is not Python');
    expect(runner.requests).toHaveLength(0);
  });
});
