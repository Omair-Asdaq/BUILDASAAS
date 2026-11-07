import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONTROL_SETTINGS, DEFAULT_SETTINGS } from '../shared/ipc.js';
import type { Project, ServiceStatus } from '../shared/ipc.js';
import { ServiceManager } from './services.js';

const project: Project = {
  id: 'a',
  name: 'A',
  root: 'C:/projects/a',
  createdAt: '',
  updatedAt: '',
  status: 'active',
  gitInitialized: false,
  lastRunId: null,
};

const modelRoutes = {
  model: {
    ...DEFAULT_CONTROL_SETTINGS.model,
    baseUrl: 'https://coder.test',
    model: 'coder',
    family: 'one',
  },
  reviewModel: {
    ...DEFAULT_CONTROL_SETTINGS.reviewModel,
    baseUrl: 'https://review.test',
    model: 'review',
    family: 'two',
  },
};

function fixture(control = { ...DEFAULT_CONTROL_SETTINGS, ...modelRoutes }) {
  const manager = new ServiceManager({
    settings: { get: () => ({ ...DEFAULT_SETTINGS, repoRoot: 'C:/repo', control }) } as never,
    secrets: { get: () => 'test-only', ensureApiToken: () => 'test-only' } as never,
    projects: {
      active: () => project,
      list: () => [project, { ...project, id: 'b', root: 'C:/projects/b' }],
    } as never,
    send: vi.fn(),
  });
  const internals = manager as unknown as {
    workerEnv(project: Project): NodeJS.ProcessEnv;
    waitForApi(timeout: number, guard?: () => void): Promise<boolean>;
    ensureDocker(): Promise<void>;
    ensureBuilt(root: string, force: boolean): Promise<void>;
    composeUp(egress: boolean): Promise<void>;
    waitForCompose(services: readonly string[], root: string, timeout: number): Promise<boolean>;
    composeHealth(raw: string, services: readonly string[]): boolean;
    runFixed(
      executable: string,
      args: string[],
      source: string,
      cwd?: string,
      env?: NodeJS.ProcessEnv,
    ): Promise<number>;
    startApi(root: string, guard: () => void): Promise<void>;
    startWorker(root: string, project: Project, guard: () => void): Promise<void>;
    spawnNode(entry: string, env: NodeJS.ProcessEnv, cwd: string): ChildProcess;
    api: ChildProcess | null;
    worker: ChildProcess | null;
    launchNonce: string | null;
    statusValue: ServiceStatus;
  };
  return { manager, internals };
}

function fakeChild(): ChildProcess & { stdout: PassThrough; stderr: PassThrough } {
  const child = new EventEmitter() as unknown as ChildProcess & {
    stdout: PassThrough;
    stderr: PassThrough;
  };
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  Object.defineProperty(child, 'exitCode', { value: null, writable: true });
  Object.defineProperty(child, 'killed', { value: false, writable: true });
  child.kill = vi.fn(() => {
    Object.defineProperty(child, 'killed', { value: true, writable: true });
    child.emit('exit', null, 'SIGTERM');
    return true;
  });
  return child;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('local service startup', () => {
  it('polls the same API health route as the control client', async () => {
    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    const { internals } = fixture();
    expect(await internals.waitForApi(100)).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8787/api/health',
      expect.objectContaining({ signal: expect.anything() }),
    );
  });

  it('grants install-only and execution-only access independently and records all project roots', () => {
    const control = {
      ...DEFAULT_CONTROL_SETTINGS,
      agentEgress: [],
      agentInstallEgress: ['registry.npmjs.org'],
    };
    const { internals } = fixture(control);
    const env = internals.workerEnv(project);
    expect(env.SANDBOX_EGRESS_HOSTS).toBe('registry.npmjs.org');
    expect(JSON.parse(env.AGENT_PATH_PROJECT_ROOTS ?? '{}')).toHaveProperty('b');
    control.agentInstall = null;
    control.agentEgress = ['example.org'];
    const execution = internals.workerEnv(project);
    expect(execution.SANDBOX_EGRESS_HOSTS).toBe('example.org');
    expect(execution.AGENT_PATH_INSTALL_EGRESS).toBe('');
    expect(execution.AGENT_PATH_INSTALL).toBeUndefined();
  });

  it('starts the Compose proxy for installation access and coalesces concurrent starts', async () => {
    const { manager, internals } = fixture();
    vi.spyOn(internals, 'ensureDocker').mockResolvedValue();
    vi.spyOn(internals, 'ensureBuilt').mockResolvedValue();
    const compose = vi.spyOn(internals, 'composeUp').mockResolvedValue();
    vi.spyOn(internals, 'startApi').mockResolvedValue();
    const worker = vi.spyOn(internals, 'startWorker').mockResolvedValue();
    const first = manager.start();
    expect(manager.start()).toBe(first);
    await first;
    expect(compose).toHaveBeenCalledWith(true);
    expect(worker).toHaveBeenCalledTimes(1);
    internals.api = fakeChild();
    internals.worker = fakeChild();
    internals.statusValue = {
      ...manager.status(),
      api: 'running',
      worker: 'running',
      apiHealthy: true,
      workerReady: true,
    };
    expect((await manager.start()).api).toBe('running');
    expect(worker).toHaveBeenCalledTimes(1);
  });

  it('waits for Compose readiness and requests it with --wait', async () => {
    const { internals } = fixture({
      ...DEFAULT_CONTROL_SETTINGS,
      ...modelRoutes,
      agentEgress: ['example.org'],
      agentInstallEgress: ['registry.npmjs.org'],
    });
    const run = vi.spyOn(internals, 'runFixed').mockResolvedValue(0);
    vi.spyOn(internals, 'waitForCompose').mockResolvedValue(true);
    await internals.composeUp(true);
    expect(run).toHaveBeenCalledWith(
      'docker',
      ['compose', 'up', '-d', '--wait', 'postgres', 'redis', 'egress-proxy'],
      'docker',
      'C:/repo',
      expect.objectContaining({ SANDBOX_EGRESS_HOSTS: 'example.org,registry.npmjs.org' }),
    );
  });

  it('reads compose health from `docker compose ps` without a healthcheck as ready', () => {
    const { internals } = fixture();
    const raw = [
      JSON.stringify({ Service: 'postgres', State: 'running', Health: 'healthy' }),
      JSON.stringify({ Service: 'redis', State: 'running', Health: '' }),
    ].join('\n');
    expect(internals.composeHealth(raw, ['postgres', 'redis'])).toBe(true);
    expect(internals.composeHealth(raw, ['postgres', 'redis', 'egress-proxy'])).toBe(false);
    expect(
      internals.composeHealth(
        JSON.stringify({ Service: 'postgres', State: 'running', Health: 'starting' }),
        ['postgres'],
      ),
    ).toBe(false);
  });

  it('refuses a foreign listener on the API port instead of calling it healthy', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}')));
    const { manager, internals } = fixture({ ...DEFAULT_CONTROL_SETTINGS, ...modelRoutes, manageServices: false });
    vi.spyOn(internals, 'ensureBuilt').mockResolvedValue();
    await expect(manager.start()).rejects.toThrow(/another process is already answering/);
    expect(manager.status().api).toBe('error');
    expect(manager.status().detail).toMatch(/another process is already answering/);
  });

  it('rejects a health answer carrying a different launch instance', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ ok: true, instance: 'someone-else' }))),
    );
    const { internals } = fixture();
    internals.launchNonce = 'this-launch';
    await expect(internals.waitForApi(200)).rejects.toThrow(/not the API this app started/);
  });

  it('cancels an in-flight start when Stop intervenes and never starts the worker', async () => {
    const { manager, internals } = fixture();
    let release: (() => void) | null = null;
    vi.spyOn(internals, 'ensureDocker').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    vi.spyOn(internals, 'ensureBuilt').mockResolvedValue();
    const compose = vi.spyOn(internals, 'composeUp').mockResolvedValue();
    vi.spyOn(internals, 'startApi').mockResolvedValue();
    const worker = vi.spyOn(internals, 'startWorker').mockResolvedValue();
    const started = manager.start();
    await manager.stop();
    release?.();
    const status = await started;
    expect(status.api).toBe('stopped');
    expect(status.worker).toBe('stopped');
    expect(status.projectId).toBeNull();
    expect(compose).not.toHaveBeenCalled();
    expect(worker).not.toHaveBeenCalled();
  });

  it('Stop waits for the child exit and clears stale readiness', async () => {
    const { manager, internals } = fixture();
    const child = fakeChild();
    internals.api = child;
    internals.statusValue = {
      ...manager.status(),
      api: 'running',
      worker: 'running',
      apiHealthy: true,
      workerReady: true,
      projectId: 'a',
    };
    const stopped = await manager.stop();
    expect(child.kill).toHaveBeenCalled();
    expect(stopped.api).toBe('stopped');
    expect(stopped.worker).toBe('stopped');
    expect(stopped.workerReady).toBe(false);
    expect(stopped.projectId).toBeNull();
    expect(stopped.apiHealthy).toBe(false);
  });

  it('stops only the worker and leaves the API running', async () => {
    const { manager, internals } = fixture();
    const api = fakeChild();
    const worker = fakeChild();
    internals.api = api;
    internals.worker = worker;
    internals.statusValue = {
      ...manager.status(),
      api: 'running',
      worker: 'running',
      apiHealthy: true,
      workerReady: true,
      projectId: 'a',
    };
    const stopped = await manager.stopWorker();
    expect(worker.kill).toHaveBeenCalled();
    expect(api.kill).not.toHaveBeenCalled();
    expect(stopped.api).toBe('running');
    expect(stopped.worker).toBe('stopped');
    expect(stopped.workerReady).toBe(false);
    expect(stopped.projectId).toBeNull();
  });

  it('returns the last transition time from status() without re-stamping it', async () => {
    const { manager } = fixture();
    const first = manager.status().updatedAt;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(manager.status().updatedAt).toBe(first);
  });

  it('derives worker readiness from the worker ready line, not a fixed delay', async () => {
    const { manager, internals } = fixture();
    const child = fakeChild();
    vi.spyOn(internals, 'spawnNode').mockReturnValue(child);
    const starting = internals.startWorker('C:/repo', project, () => undefined);
    expect(manager.status().workerReady).toBe(false);
    child.stdout.write('booting\n');
    child.stdout.write("worker ready — queue 'runs' with 4 stage handler(s)\n");
    await expect(starting).resolves.toBeUndefined();
    expect(manager.status().workerReady).toBe(true);
    expect(manager.status().projectId).toBe('a');
  });

  it('reports a worker that exits during startup as a failure', async () => {
    const { internals } = fixture();
    const child = fakeChild();
    vi.spyOn(internals, 'spawnNode').mockReturnValue(child);
    const starting = internals.startWorker('C:/repo', project, () => undefined);
    child.emit('exit', 3, null);
    await expect(starting).rejects.toThrow(/worker exited during startup/);
  });
});
