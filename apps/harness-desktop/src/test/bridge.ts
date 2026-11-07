import { vi } from 'vitest';

import type {
  HarnessSnapshot,
  HarnessBridge,
  LibraryView,
  RepoSnapshot,
  RunIndexEntry,
  Settings,
} from '../../shared/ipc.js';
import { DEFAULT_SETTINGS } from '../../shared/ipc.js';

export function makeSettings(overrides: Partial<Settings> = {}): Settings {
  return { ...DEFAULT_SETTINGS, ...overrides };
}

export function makeRepo(overrides: Partial<RepoSnapshot> = {}): RepoSnapshot {
  return {
    root: 'C:/repo',
    name: 'repo',
    branch: 'main',
    commit: 'abc1234',
    dirty: false,
    packageManager: 'pnpm@12.6.0',
    nodeVersion: 'v22.0.0',
    hasPackageJson: true,
    hasBenchmark: true,
    hasApps: true,
    benchmarkCli: true,
    ...overrides,
  };
}

export function makeHarness(overrides: Partial<HarnessSnapshot> = {}): HarnessSnapshot {
  return {
    dir: 'C:/repo/harness',
    files: [
      { path: 'systemprompt.md', content: 'You are an analyst.\n' },
      { path: 'guardrails.md', content: 'Never delete files outside the project.\n' },
    ],
    validation: { ok: true, problems: [] },
    groups: [
      {
        name: 'always-on',
        kind: 'always-on',
        description: 'Always in context.',
        files: ['systemprompt.md', 'guardrails.md'],
      },
    ],
    offSurface: [],
    loadedAt: '2026-10-26T12:00:00.000Z',
    ...overrides,
  };
}

export function makeRun(overrides: Partial<RunIndexEntry> = {}): RunIndexEntry {
  return {
    id: 'audit-run',
    relativePath: 'audit-run',
    resultsPath: 'C:/repo/benchmark/.out/audit-run/results.json',
    summaryPath: 'C:/repo/benchmark/.out/audit-run/summary.json',
    generatedAt: '2026-10-26T12:00:00.000Z',
    executor: 'live',
    split: 'dev',
    runCount: 2,
    successRate: 0.5,
    costUsd: 0.12,
    tokens: 1200,
    agentSteps: 4,
    toolErrors: 0,
    failures: 1,
    error: null,
    ...overrides,
  };
}

export function installBridge(options: {
  settings?: Partial<Settings>;
  repo?: Partial<RepoSnapshot>;
  harness?: Partial<HarnessSnapshot>;
  runs?: RunIndexEntry[];
  library?: Partial<LibraryView>;
} = {}): HarnessBridge {
  let settings = makeSettings(options.settings);
  const repo = makeRepo(options.repo);
  const harness = makeHarness(options.harness);
  const library: LibraryView = {
    path: 'C:/repo/library.json',
    entries: [],
    rendered: 'empty',
    ...options.library,
  };
  const runs = options.runs ?? [];
  const emptySecrets = {
    apiToken: false,
    modelApiKey: false,
    reviewModelApiKey: false,
    anthropicApiKey: false,
    openaiApiKey: false,
    googleApiKey: false,
    searchApiKey: false,
  };
  const emptyTurn = {
    conversationId: 'chat-1',
    messages: [],
    pending: null,
    error: null,
    busy: false,
    status: 'idle' as const,
  };
  const serviceStatus = {
    docker: 'available' as const,
    api: 'stopped' as const,
    worker: 'stopped' as const,
    apiUrl: 'http://127.0.0.1:8787',
    apiHealthy: false,
    workerReady: false,
    projectId: null,
    detail: null,
    updatedAt: '2026-10-26T12:00:00.000Z',
    startedAt: null,
  };
  const bridge: HarnessBridge = {
    secrets: {
      status: vi.fn(async () => emptySecrets),
      set: vi.fn(async () => emptySecrets),
      clear: vi.fn(async () => emptySecrets),
      rotateApiToken: vi.fn(async () => ({
        status: emptySecrets,
        restarted: false,
        detail: 'rotated in this test',
      })),
    },
    services: {
      status: vi.fn(async () => serviceStatus),
      start: vi.fn(async () => serviceStatus),
      stop: vi.fn(async () => serviceStatus),
      restart: vi.fn(async () => serviceStatus),
      restartWorker: vi.fn(async () => serviceStatus),
      stopWorker: vi.fn(async () => serviceStatus),
      stopContainers: vi.fn(async () => serviceStatus),
      rebuildBackend: vi.fn(async () => serviceStatus),
      startDocker: vi.fn(async () => serviceStatus),
      openDockerDashboard: vi.fn(async () => undefined),
      openComposeFile: vi.fn(async () => undefined),
      logs: vi.fn(async () => []),
      clearLogs: vi.fn(async () => undefined),
      onLog: vi.fn(() => () => undefined),
      onStatus: vi.fn(() => () => undefined),
    },
    models: {
      list: vi.fn(async () => []),
      test: vi.fn(async () => ({ ok: true, model: 'test', ms: 1, reply: 'OK', detail: null })),
    },
    research: {
      testSearch: vi.fn(async () => ({
        ok: true,
        provider: 'duckduckgo',
        ms: 1,
        resultCount: 1,
        sample: ['A result'],
        detail: 'Searched with duckduckgo in 1 ms — 1 result(s).',
      })),
    },
    control: {
      health: vi.fn(async () => false),
      listRuns: vi.fn(async () => []),
      getRun: vi.fn(async () => {
        throw new Error('control API not configured in this test');
      }),
      events: vi.fn(async () => []),
      approvalsForRun: vi.fn(async () => []),
      createRun: vi.fn(async () => {
        throw new Error('control API not configured in this test');
      }),
      pendingApprovals: vi.fn(async () => []),
      decide: vi.fn(async () => {
        throw new Error('control API not configured in this test');
      }),
      governance: vi.fn(async () => ({ decisionsRead: 0, patterns: [] })),
      killSwitches: vi.fn(async () => []),
      setKillSwitch: vi.fn(async () => {
        throw new Error('control API not configured in this test');
      }),
      alerts: vi.fn(async () => []),
      ackAlert: vi.fn(async () => undefined),
    },
    projects: {
      list: vi.fn(async () => []),
      create: vi.fn(async (input) => ({
        id: 'p-test',
        name: input.name,
        root: input.root,
        createdAt: '2026-10-26T12:00:00.000Z',
        updatedAt: '2026-10-26T12:00:00.000Z',
        status: 'active' as const,
        gitInitialized: input.initGit,
        lastRunId: null,
      })),
      setActive: vi.fn(async (projectId) => ({
        id: projectId,
        name: 'Test',
        root: 'C:/project',
        createdAt: '2026-10-26T12:00:00.000Z',
        updatedAt: '2026-10-26T12:00:00.000Z',
        status: 'active' as const,
        gitInitialized: true,
        lastRunId: null,
      })),
      open: vi.fn(async () => 'C:/project'),
      chooseFolder: vi.fn(async () => null),
      runs: vi.fn(async () => []),
      promote: vi.fn(async (projectId, runId) => ({
        projectId,
        runId,
        written: [],
        overwritten: [],
        conflicts: [],
        backupDir: null,
        commit: null,
      })),
      previewPromotion: vi.fn(async (projectId, runId) => ({
        projectId,
        runId,
        files: [],
        conflicts: [],
        unchanged: [],
        blocked: null,
        backupDir: null,
      })),
      rename: vi.fn(async (projectId, name) => ({
        id: projectId,
        name,
        root: 'C:/project',
        createdAt: '2026-10-26T12:00:00.000Z',
        updatedAt: '2026-10-26T12:00:00.000Z',
        status: 'active' as const,
        gitInitialized: true,
        lastRunId: null,
      })),
      archive: vi.fn(async (projectId) => ({
        id: projectId,
        name: 'Archived',
        root: 'C:/project',
        createdAt: '2026-10-26T12:00:00.000Z',
        updatedAt: '2026-10-26T12:00:00.000Z',
        status: 'archived' as const,
        gitInitialized: true,
        lastRunId: null,
      })),
      unregister: vi.fn(async () => undefined),
    },
    artifacts: {
      load: vi.fn(async () => {
        throw new Error('artifacts not configured in this test');
      }),
      readFile: vi.fn(async () => {
        throw new Error('artifacts not configured in this test');
      }),
      open: vi.fn(async () => ''),
    },
    reference: {
      list: vi.fn(async () => []),
    },
    chat: {
      send: vi.fn(async () => emptyTurn),
      confirm: vi.fn(async () => emptyTurn),
      cancel: vi.fn(async () => emptyTurn),
      history: vi.fn(async () => ({ ...emptyTurn, conversationId: 'chat-test' })),
      reset: vi.fn(async () => ({ ...emptyTurn, conversationId: 'chat-new' })),
      sessions: vi.fn(async () => []),
      openSession: vi.fn(async (conversationId: string) => ({ ...emptyTurn, conversationId })),
      renameSession: vi.fn(async () => []),
      removeSession: vi.fn(async () => []),
    },
    settings: {
      get: vi.fn(async () => settings),
      save: vi.fn(async (patch) => {
        settings = { ...settings, ...patch };
        return settings;
      }),
    },
    repo: {
      detect: vi.fn(async () => ({ path: repo.root, snapshot: repo, reason: null })),
      validate: vi.fn(async () => repo),
      choose: vi.fn(async () => repo),
      open: vi.fn(async () => undefined),
    },
    harness: {
      load: vi.fn(async () => harness),
      compose: vi.fn(async () => ({
        reference: {
          taskId: 'task-1',
          outcome: 'failed' as const,
          stages: ['plan'],
          toolCalls: 1,
          toolErrors: 0,
          failure: null,
          costUsd: 0,
          artifactDigest: null,
        },
        probes: [],
        decisions: [],
        keptBase: true,
        outDir: 'C:/repo/out',
        written: [],
        conflict: null,
      })),
      starter: vi.fn(async () => harness),
    },
    library: {
      load: vi.fn(async () => library),
      select: vi.fn(async () => []),
      create: vi.fn(async () => library),
    },
    runs: {
      list: vi.fn(async () => runs),
      detail: vi.fn(async () => {
        throw new Error('run detail not configured in this test');
      }),
    },
    cli: {
      run: vi.fn(async (request) => ({
        id: 'run-1',
        command: request.command,
        label: 'Fixture',
        startedAt: '2026-10-26T12:00:00.000Z',
      })),
      stop: vi.fn(async () => undefined),
      list: vi.fn(async () => []),
      onEvent: vi.fn(() => () => undefined),
      onExit: vi.fn(() => () => undefined),
    },
    dialog: {
      directory: vi.fn(async () => null),
      file: vi.fn(async () => null),
      save: vi.fn(async () => null),
    },
    shell: {
      openPath: vi.fn(async () => ''),
      showItemInFolder: vi.fn(async () => undefined),
      openExternal: vi.fn(async () => undefined),
    },
    app: {
      info: vi.fn(async () => ({
        name: 'BUILDASAAS',
        version: '0.1.0',
        electron: '45.0.0',
        chrome: '140',
        node: '22',
        platform: 'win32',
      })),
    },
  };
  window.harness = bridge;
  return bridge;
}
