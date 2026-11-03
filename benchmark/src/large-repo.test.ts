import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { HttpResponse, Transport } from '@buildasaas/model-gateway';
import type { SandboxRunRequest, SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';
import { afterAll, describe, expect, it } from 'vitest';

import { resolveConfiguration } from './configurations.js';
import { writeTaskFixture } from './fixtures.js';
import { EDIT_FORMAT, contextModeFor, contextStageRecord, createLiveExecutor, workspaceFor } from './live-executor.js';
import type { LiveExecutorOptions, LiveRoute } from './live-executor.js';
import { loadTasks } from './manifest.js';
import type { ConfigurationId, ResolvedConfiguration, Task, TaskRunRecord, TaskSet } from './types.js';

const dirs: string[] = [];

it('refuses to report an unpriced context call as a numeric benchmark cost', () => {
  expect(() => contextStageRecord({
    mode: 'fixed', editFormat: EDIT_FORMAT, report: null,
    entries: [{
      provider: 'openai', model: 'unpriced', tokensIn: 10, tokensOut: 2, reasoningTokens: null,
      cached: false, cacheKind: 'none', outcome: 'succeeded', savedUsd: 0,
      savedTokensIn: 0, savedTokensOut: 0, latencyMs: 1, costUsd: null,
      promptVersion: 'agent-path/context@2',
    }],
  })).toThrow(/benchmark model cost is unknown/);
});

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** A file larger than the whole fixed view, so only the whole-repository arms can show it. */
const BIG = `export const big = '${'b'.repeat(70_000)}';\n`;

function corpus(set: TaskSet): Task {
  const root = tempDir('buildasaas-large-');
  const dir = writeTaskFixture(root, { id: 'lr-1', set });
  writeFileSync(join(dir, 'snapshot', 'src', 'big.ts'), BIG, 'utf8');
  const task = loadTasks(root)[0];
  if (task === undefined) {
    throw new Error('the fixture corpus did not load');
  }
  return task;
}

interface Seen {
  body: string;
}

function response(content: string): HttpResponse {
  const body = {
    choices: [{ message: { content }, finish_reason: 'stop' }],
    content: [{ type: 'text', text: content }],
    usage: { prompt_tokens: 100, completion_tokens: 10, input_tokens: 100, output_tokens: 10 },
  };
  return { ok: true, status: 200, json: () => Promise.resolve(body), text: () => Promise.resolve(content) };
}

/** Answers each role by its instruction; the coder's edit is `edit`. */
function model(seen: Seen[], edit = { search: 'value = 1', replace: 'value = 2' }): Transport {
  return (_url, init) => {
    const body = init.body ?? '';
    seen.push({ body });
    const content = body.includes('You are the context decision model')
      ? JSON.stringify({ required: [{ path: 'src/value.ts', reason: 'edited' }] })
      : body.includes('You are the reviewer')
        ? JSON.stringify({ accepted: true, findings: [] })
        : body.includes('You are the QA specialist')
          ? JSON.stringify({ content: '// qa\n' })
          : body.includes('You are the implementation agent')
            ? JSON.stringify({ summary: 'done', edits: [{ path: 'src/value.ts', ...edit }] })
            : '1. change value';
    return Promise.resolve(response(content));
  };
}

class Runner implements SandboxRunner {
  run(_request: SandboxRunRequest): Promise<SandboxRunResult> {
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

const REVIEWER: LiveRoute = { ...CODER, provider: 'anthropic', model: 'reviewer-model', family: 'family-reviewer', baseUrl: 'https://api.anthropic.com' };

function options(transport: Transport): LiveExecutorOptions {
  return {
    root: tempDir('buildasaas-large-root-'),
    image: 'node:20',
    checks: [{ name: 'build', command: ['pnpm', 'build'] }],
    maxRevisions: 2,
    coder: CODER,
    reviewer: REVIEWER,
    budget: { maxTokens: 10_000_000, capUsd: 10 },
    acceptanceCommand: ['node', 'acceptance.mjs'],
    runner: new Runner(),
    transport,
  };
}

function configuration(id: ConfigurationId): ResolvedConfiguration {
  return resolveConfiguration({ id, environment: 'sandbox', sets: ['large-repo'] });
}

async function run(settings: LiveExecutorOptions, task: Task, id: ConfigurationId): Promise<TaskRunRecord> {
  return createLiveExecutor(settings).executor({ task, configuration: configuration(id), repeat: 0, seed: 's', split: 'dev' });
}

describe('what each arm is shown, and how its coder edits', () => {
  it('selects only for C on the large-repo set, and holds every arm on every set to edits', () => {
    const large = corpus('large-repo');
    const primary = corpus('primary');
    expect((['A', 'B', 'C', 'A-full', 'C-full'] as const).map((id) => contextModeFor(configuration(id), large))).toEqual(['fixed', 'fixed', 'selected', 'full', 'full']);
    expect(contextModeFor(configuration('C'), primary)).toBe('fixed');
    expect(EDIT_FORMAT).toBe('search-replace');
  });

  it('gives A the fixed view and A-full the whole repository, with the same edit instruction', async () => {
    const task = corpus('large-repo');
    const fixedSeen: Seen[] = [];
    const fixedSettings = options(model(fixedSeen));
    const fixed = await run(fixedSettings, task, 'A');
    const fullSeen: Seen[] = [];
    const full = await run(options(model(fullSeen)), task, 'A-full');
    expect(fixed.outcome).toBe('succeeded');
    expect(full.outcome).toBe('succeeded');
    expect(fixedSeen[0]?.body).not.toContain('b'.repeat(70_000));
    expect(fixedSeen[0]?.body).toContain('truncated: 50023 more characters not shown');
    expect(fullSeen[0]?.body).toContain('b'.repeat(70_000));
    for (const seen of [fixedSeen, fullSeen]) {
      expect(seen[1]?.body).toContain('Change an existing file with \\"edits\\"');
    }
    expect(readFileSync(join(workspaceFor(fixedSettings.root, task.manifest.id, 'A', 0), 'src', 'value.ts'), 'utf8')).toBe('export const value = 2;\n');
    expect(fixed.context).toMatchObject({ mode: 'fixed', editFormat: 'search-replace', rounds: 0, calls: 0, costUsd: 0 });
    expect(full.context).toMatchObject({ mode: 'full', editFormat: 'search-replace' });
  });

  it('fails A without writing anything when an edit does not apply', async () => {
    const task = corpus('large-repo');
    const settings = options(model([], { search: 'value = 9', replace: 'value = 2' }));
    const record = await run(settings, task, 'A');
    expect(record.outcome).toBe('failed');
    expect(record.nullReason).toContain("the coder's edits did not apply, so nothing was written");
    expect(readFileSync(join(workspaceFor(settings.root, task.manifest.id, 'A', 0), 'src', 'value.ts'), 'utf8')).toBe('export const value = 1;\n');
  });

  it('runs C’s context stage first and records its rounds and cost apart from the coder', async () => {
    const task = corpus('large-repo');
    const seen: Seen[] = [];
    const record = await run(options(model(seen)), task, 'C');
    expect(record.outcome).toBe('succeeded');
    expect(seen[0]?.body).toContain('You are the context decision model');
    expect(seen[0]?.body).not.toContain('b'.repeat(1_000));
    const plan = seen.find((entry) => entry.body.includes('Decompose this specification'))?.body ?? '';
    expect(plan).toContain('--- src/value.ts');
    expect(plan).not.toContain('--- src/big.ts');
    expect(record.context).toMatchObject({ mode: 'selected', editFormat: 'search-replace', rounds: 1, files: 1, calls: 1 });
    expect(record.context?.costUsd).toBeGreaterThan(0);
    expect(record.context?.costUsd).toBeLessThan(record.efficiency.costUsd);
  });

  it('holds an earlier set’s run to edits too, with the fixed view and no context record', async () => {
    const task = corpus('primary');
    const seen: Seen[] = [];
    const record = await run(options(model(seen)), task, 'C');
    expect(record.outcome).toBe('succeeded');
    expect(record.context).toBeUndefined();
    expect(record.governance.declined).toEqual([]);
    const coder = seen.find(({ body }) => body.includes('You are the implementation agent'));
    expect(coder?.body).toContain('Change an existing file with \\"edits\\"');
    expect(coder?.body).not.toContain('reply {\\"missing\\"');
  });
});
