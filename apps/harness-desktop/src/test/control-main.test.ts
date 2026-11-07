import { mkdirSync, mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadArtifacts, readArtifactFile } from '../../electron/artifacts.js';
import { ChatService, chatCompletionsUrl } from '../../electron/chat.js';
import { fetchProviderModels, modelCatalogUrl } from '../../electron/model-catalog.js';
import { ProjectStore } from '../../electron/projects.js';
import { buildReference } from '../../electron/reference.js';
import { runWorkspaceSegment } from '../../electron/run-paths.js';
import { SettingsStore } from '../../electron/settings.js';
import { DEFAULT_CONTROL_SETTINGS, DEFAULT_SETTINGS } from '../../shared/ipc.js';

const dirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `buildasaas-${prefix}-`));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  vi.unstubAllGlobals();
});

describe('project store', () => {
  it('creates a project, ignores .buildasaas and lets a run promote with conflict review', () => {
    const root = tempDir('project');
    const store = new ProjectStore(join(tempDir('state'), 'projects.json'));
    const project = store.create({ name: 'Atlas', root, initGit: false });
    expect(project.status).toBe('active');
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toContain('.buildasaas/');

    const runId = 'run-demo';
    store.addRun({
      runId,
      projectId: project.id,
      mode: 'task',
      spec: 'build the formatter',
      createdAt: '2026-10-26T18:00:00.000Z',
      status: 'succeeded',
      criticality: null,
      promotedAt: null,
    });
    expect(store.runs(project.id)).toHaveLength(1);
    expect(store.active()?.id).toBe(project.id);

    const workspace = join(root, '.buildasaas', 'runs', runWorkspaceSegment(runId), 'workspace');
    mkdirSync(join(workspace, 'src'), { recursive: true });
    writeFileSync(join(workspace, 'README.md'), '# New readme\n');
    writeFileSync(join(workspace, 'src', 'app.ts'), 'export const app = true;\n');
    writeFileSync(join(root, 'README.md'), '# Existing\n');

    const conflict = store.promote(project.id, runId);
    expect(conflict.conflicts).toEqual(['README.md']);
    expect(conflict.written).toEqual([]);

    const promoted = store.promote(project.id, runId, true);
    expect(promoted.written).toEqual(['README.md', 'src/app.ts']);
    expect(promoted.overwritten).toEqual(['README.md']);
    expect(readFileSync(join(root, 'README.md'), 'utf8')).toBe('# New readme\n');
    expect(readFileSync(join(root, 'src', 'app.ts'), 'utf8')).toBe('export const app = true;\n');
    expect(readFileSync(join(promoted.backupDir ?? '', 'README.md'), 'utf8')).toBe('# Existing\n');
    expect(store.runs(project.id)[0]?.promotedAt).not.toBeNull();
  });

  it('refuses a promotion for a run that has not succeeded', () => {
    const root = tempDir('guard');
    const store = new ProjectStore(join(tempDir('state'), 'projects.json'));
    const project = store.create({ name: 'Guard', root, initGit: false });
    store.addRun({
      runId: 'run-pending',
      projectId: project.id,
      mode: 'task',
      spec: 'guard',
      createdAt: '2026-10-26T18:00:00.000Z',
      status: 'running',
      criticality: null,
      promotedAt: null,
    });
    mkdirSync(
      join(root, '.buildasaas', 'runs', runWorkspaceSegment('run-pending'), 'workspace'),
      { recursive: true },
    );
    writeFileSync(
      join(root, '.buildasaas', 'runs', runWorkspaceSegment('run-pending'), 'workspace', 'a.txt'),
      'a',
    );
    expect(() => store.promote(project.id, 'run-pending')).toThrow(/succeeded run/);
    const preview = store.previewPromotion(project.id, 'run-pending');
    expect(preview.blocked).toMatch(/succeeded run/);
    expect(preview.files).toEqual(['a.txt']);
    expect(existsSync(join(root, 'a.txt'))).toBe(false);
  });

  it('refuses a non-empty project folder and switches the active project', () => {
    const first = tempDir('first');
    const second = tempDir('second');
    writeFileSync(join(second, 'keep.txt'), 'keep');
    const store = new ProjectStore(join(tempDir('state'), 'projects.json'));
    const one = store.create({ name: 'One', root: first, initGit: false });
    expect(() => store.create({ name: 'Two', root: second, initGit: false })).toThrow(/must be empty/);
    const two = store.create({ name: 'Two', root: tempDir('third'), initGit: false });
    expect(store.active()?.id).toBe(one.id);
    expect(store.setActive(two.id).id).toBe(two.id);
    expect(store.active()?.id).toBe(two.id);
  });
});

describe('run artifacts', () => {
  it('reads plan, builds, verification, contexts and a path-guarded file', () => {
    const root = tempDir('artifacts');
    const store = new ProjectStore(join(tempDir('state'), 'projects.json'));
    const project = store.create({ name: 'Atlas', root, initGit: false });
    const runId = 'run-artifacts';
    const runRoot = join(root, '.buildasaas', 'runs', runWorkspaceSegment(runId));
    const workspace = join(runRoot, 'workspace');
    mkdirSync(join(workspace, 'src'), { recursive: true });
    writeFileSync(join(workspace, 'src', 'app.ts'), 'export const x = 1;\n');

    const context = {
      policy: 'adaptive',
      policyVersion: 'context@1',
      stage: 'code',
      budgetChars: 60_000,
      usedChars: 10,
      included: [{ path: 'src/app.ts', reason: 'named by the task', chars: 10, truncated: false }],
      omitted: [],
    };
    const artifacts = [
      {
        kind: 'plan',
        v: 1,
        typed: true,
        text: '1. do it',
        conventions: [],
        steps: [{ text: 'do it', files: ['src/app.ts'] }],
        filesToChange: ['src/app.ts'],
        acceptanceCriteria: [],
        openQuestions: [],
        specHash: 'hash',
        context,
      },
      {
        kind: 'build',
        v: 1,
        attempt: 1,
        summary: 'done',
        files: [{ path: 'src/app.ts', before: null, after: 'export const x = 1;\n' }],
        checks: [{ name: 'test', status: 'passed', detail: 'ok' }],
        passed: true,
        qa: null,
        knownLimitations: [],
        upstream: 'plan-hash',
        context,
      },
      {
        kind: 'verification',
        v: 1,
        accepted: true,
        independent: true,
        family: 'reviewer',
        findings: [],
        detail: 'accepted',
        upstream: 'build-hash',
      },
    ];
    writeFileSync(join(runRoot, 'artifacts.jsonl'), `${artifacts.map((entry) => JSON.stringify(entry)).join('\n')}\n`);

    const bundle = loadArtifacts(store, project.id, runId);
    expect(bundle.plan?.kind).toBe('plan');
    expect(bundle.builds).toHaveLength(1);
    expect(bundle.verification?.accepted).toBe(true);
    expect(bundle.contexts).toEqual([{ stage: 'plan', manifest: context }, { stage: 'code:attempt-1', manifest: context }]);
    expect(bundle.files).toEqual([{ path: 'src/app.ts', bytes: 20 }]);
    expect(readArtifactFile(store, project.id, runId, 'src/app.ts')).toBe('export const x = 1;\n');
    expect(() => readArtifactFile(store, project.id, runId, '../escape.txt')).toThrow(/invalid workspace path/);
  });
});

describe('chat endpoint', () => {
  it('adds the OpenAI wire path once, including for Command Code', () => {
    expect(chatCompletionsUrl('https://api.commandcode.ai/provider')).toBe(
      'https://api.commandcode.ai/provider/v1/chat/completions',
    );
    expect(chatCompletionsUrl('https://api.openai.com/v1')).toBe(
      'https://api.openai.com/v1/chat/completions',
    );
    expect(chatCompletionsUrl('https://api.groq.com/openai/')).toBe(
      'https://api.groq.com/openai/v1/chat/completions',
    );
    expect(chatCompletionsUrl('https://gateway.example/v1/chat/completions')).toBe(
      'https://gateway.example/v1/chat/completions',
    );
  });
});

describe('model catalog', () => {
  it('uses the provider v1 models route and accepts an existing v1 root', () => {
    expect(modelCatalogUrl('https://api.commandcode.ai/provider')).toBe(
      'https://api.commandcode.ai/provider/v1/models',
    );
    expect(modelCatalogUrl('https://api.openai.com/v1')).toBe('https://api.openai.com/v1/models');
    expect(modelCatalogUrl('https://api.openai.com/v1/models')).toBe(
      'https://api.openai.com/v1/models',
    );
  });

  it('GETs the listing with the key and normalises ids, context and names', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          data: [
            { id: 'reflection/beam:free', name: 'Beam 1.0', context_window: 1_050_000 },
            { id: 'deepseek/deepseek-v4.1-flash', context_length: 1_000_000 },
            'plain-model-id',
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const models = await fetchProviderModels('https://api.commandcode.ai/provider', 'test-key');
    expect(models.map((model) => model.id)).toEqual([
      'deepseek/deepseek-v4.1-flash',
      'plain-model-id',
      'reflection/beam:free',
    ]);
    expect(models.find((model) => model.id === 'reflection/beam:free')).toMatchObject({
      name: 'Beam 1.0',
      contextWindow: 1_050_000,
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { headers: Record<string, string> }];
    expect(url).toBe('https://api.commandcode.ai/provider/v1/models');
    expect(init.headers.Authorization).toBe('Bearer test-key');
  });

  it('names an empty listing rather than presenting it as a successful empty catalog', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    await expect(fetchProviderModels('https://api.commandcode.ai/provider', 'k')).rejects.toThrow(
      /no models/,
    );
  });
});

describe('chat reasoning replay', () => {
  it('sends the earlier assistant reasoning_content back on the next turn', async () => {
    let call = 0;
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
      call += 1;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: call === 1 ? 'first answer' : 'second answer',
                reasoning_content: call === 1 ? 'reason-1' : 'reason-2',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const settings = {
      get: () => ({
        ...DEFAULT_SETTINGS,
        control: {
          ...DEFAULT_CONTROL_SETTINGS,
          model: {
            ...DEFAULT_CONTROL_SETTINGS.model,
            provider: 'openai',
            baseUrl: 'https://api.commandcode.ai/provider',
            model: 'reflection/beam:free',
            family: 'reflection',
          },
          chatConfirmMutating: false,
        },
      }),
    } as unknown as SettingsStore;
    const chat = new ChatService({
      settings,
      secrets: {
        get: (name: string) => (name === 'modelApiKey' ? 'test-key' : null),
      } as never,
      control: {} as never,
      services: {
        status: () => ({ api: 'stopped', worker: 'stopped' }),
      } as never,
      projects: { list: () => [], active: () => null } as never,
      dir: join(tempDir('chat'), 'chats'),
    });

    await chat.send({ text: 'first' });
    await chat.send({ text: 'second' });
    const request = fetchMock.mock.calls[1]?.[1] as { body?: string } | undefined;
    const body = JSON.parse(request?.body ?? '{}') as {
      messages: { role: string; content?: string; reasoning_content?: string }[];
    };
    const assistant = body.messages.find((message) => message.role === 'assistant');
    expect(assistant?.content).toBe('first answer');
    expect(assistant?.reasoning_content).toBe('reason-1');
  });
});

describe('reference and settings', () => {
  it('parses the route table and ADRs, and clamps invalid control settings', () => {
    const root = tempDir('reference');
    mkdirSync(join(root, 'docs', 'adr'), { recursive: true });
    writeFileSync(
      join(root, 'docs', 'API.md'),
      ['| Route | Answer |', '|---|---|', '| `GET /api/health` | ok |', '| `POST /api/runs` | creates |'].join('\n'),
    );
    writeFileSync(join(root, 'docs', 'adr', '0001-test.md'), '# Test decision\n\nUse the local API.\n');
    const reference = buildReference(root);
    expect(reference.map((entry) => entry.id)).toContain('endpoint:GET /api/health');
    expect(reference.find((entry) => entry.id === 'decision:0001-test.md')?.title).toBe('Test decision');

    const file = join(tempDir('settings'), 'settings.json');
    const store = new SettingsStore(file);
    expect(store.get().control).toEqual(DEFAULT_CONTROL_SETTINGS);
    const updated = store.update({
      control: {
        ...DEFAULT_CONTROL_SETTINGS,
        apiPort: 70_000,
        apiHost: '',
        maxRevisions: 0,
        costCapUsd: -4,
        policyAllowedActions: ['read', '', 'write'],
        agentChecks: [['node', '--test']],
      },
    });
    expect(updated.control.apiPort).toBe(DEFAULT_CONTROL_SETTINGS.apiPort);
    expect(updated.control.apiHost).toBe(DEFAULT_CONTROL_SETTINGS.apiHost);
    expect(updated.control.maxRevisions).toBe(DEFAULT_CONTROL_SETTINGS.maxRevisions);
    expect(updated.control.costCapUsd).toBeNull();
    expect(updated.control.policyAllowedActions).toEqual(['read', 'write']);
  });
});
