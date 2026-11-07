import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type {
  Project,
  ServiceLog,
  ServiceStatus,
  Settings,
} from '../shared/ipc.js';
import { validateWorkerSettings } from '../shared/control-validation.js';
import { DockerDesktop } from './docker-desktop.js';
import type { CommandResult } from './docker-desktop.js';
import type { ProjectStore } from './projects.js';
import type { SecretStore } from './secrets.js';
import type { SettingsStore } from './settings.js';

const MAX_LOGS = 2_000;
const ANSI = /\u001b\[[0-9;]*m/g;
const API_READY_TIMEOUT_MS = 45_000;
const WORKER_READY_TIMEOUT_MS = 90_000;
const COMPOSE_READY_TIMEOUT_MS = 120_000;

export interface ServiceDeps {
  settings: SettingsStore;
  secrets: SecretStore;
  projects: ProjectStore;
  send: (channel: string, payload: unknown) => void;
  /** Injected in tests; the real adapter is built from the manager's own command runner. */
  docker?: DockerDesktop;
  openPath?: ((path: string) => Promise<string>) | undefined;
  platform?: NodeJS.Platform;
}

/** A Stop (or a second Start) intervened; the start must not resurrect anything. */
class StartAborted extends Error {
  constructor() {
    super('the start was cancelled');
  }
}

function controlOf(settings: Settings) {
  return settings.control;
}

function setOrDelete(env: NodeJS.ProcessEnv, name: string, value: string | null | undefined): void {
  if (value === undefined || value === null || value === '') {
    delete env[name];
  } else {
    env[name] = value;
  }
}

function jsonChecks(checks: string[][]): string {
  return JSON.stringify(
    checks.map((command, index) => ({ name: `check-${String(index + 1)}`, command })),
  );
}

function nodePath(repoRoot: string, entry: string): string {
  return join(repoRoot, entry);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The local stack. It starts Docker's Postgres/Redis, builds the API/worker when their dist is missing,
 * spawns both with the settings and encrypted keys, and reports health and logs. The renderer never
 * sees a key or starts a process itself.
 *
 * Everything here is serialised: a Stop during a Start cancels the Start at the next await and a Stop
 * waits for the child processes to exit before it reports "stopped". The status timestamp is the last
 * real transition, not the time of the read.
 */
export class ServiceManager {
  private api: ChildProcess | null = null;
  private worker: ChildProcess | null = null;
  private logs: ServiceLog[] = [];
  private epoch = 0;
  private starting: Promise<ServiceStatus> | null = null;
  private monitor: NodeJS.Timeout | null = null;
  private refreshing = false;
  private stopRequested = false;
  private launchNonce: string | null = null;
  private readonly docker: DockerDesktop;
  private statusValue: ServiceStatus = {
    docker: 'unknown',
    api: 'stopped',
    worker: 'stopped',
    apiUrl: '',
    apiHealthy: false,
    workerReady: false,
    projectId: null,
    detail: null,
    updatedAt: new Date().toISOString(),
    startedAt: null,
  };

  constructor(private readonly deps: ServiceDeps) {
    this.docker =
      deps.docker ??
      new DockerDesktop({
        run: (executable, args, options) => this.runCapture(executable, args, options, 'docker'),
        ...(deps.platform === undefined ? {} : { platform: deps.platform }),
      });
  }

  status(): ServiceStatus {
    return { ...this.statusValue };
  }

  logsList(): ServiceLog[] {
    return [...this.logs];
  }

  clearLogs(): void {
    this.logs = [];
  }

  /** The last actual transition, not the time of this call. */
  get updatedAt(): string {
    return this.statusValue.updatedAt;
  }

  start(): Promise<ServiceStatus> {
    if (this.starting !== null) {
      return this.starting;
    }
    if (this.api !== null && this.worker !== null && this.statusValue.workerReady && this.apiAlive()) {
      return Promise.resolve(this.status());
    }
    this.stopRequested = false;
    const epoch = ++this.epoch;
    const promise = this.startStack(epoch).finally(() => {
      if (this.starting === promise) {
        this.starting = null;
      }
    });
    this.starting = promise;
    return promise;
  }

  private async startStack(epoch: number): Promise<ServiceStatus> {
    const guard = (): void => {
      if (this.epoch !== epoch) {
        throw new StartAborted();
      }
    };
    this.setStatus({
      api: this.apiAlive() ? 'running' : 'starting',
      worker: this.workerAlive() && this.statusValue.workerReady ? 'running' : 'starting',
      detail: 'checking the local stack',
    });
    try {
      const settings = this.deps.settings.get();
      const control = controlOf(settings);
      const repoRoot = settings.repoRoot;
      if (repoRoot === null) {
        throw new Error('choose the BUILDASAAS repository in Settings first');
      }
      this.deps.secrets.ensureApiToken();
      this.statusValue.apiUrl = this.apiUrl();
      this.log('app', 'Starting the local control plane', 'stdout');

      if (control.manageServices) {
        await this.ensureDocker();
        guard();
      } else {
        this.setStatus({ docker: 'unknown', detail: 'using external database/redis URLs' });
      }

      const validation = this.workerValidation();
      if (Object.keys(validation).length > 0) {
        this.log('app', `worker configuration is incomplete: ${Object.values(validation).join(' ')}`, 'stderr');
      }
      await this.ensureBuilt(repoRoot, false);
      guard();
      if (control.manageServices) {
        await this.composeUp(this.egressHosts().length > 0);
        guard();
      }
      await this.startApi(repoRoot, guard);
      guard();
      const project = this.deps.projects.active();
      if (project === null) {
        this.setStatus({
          api: 'running',
          worker: 'stopped',
          workerReady: false,
          projectId: null,
          detail: 'the API is running; choose a project to start the worker',
        });
        return this.status();
      }
      if (!this.modelConfigured(control)) {
        this.setStatus({
          api: 'running',
          worker: 'stopped',
          workerReady: false,
          projectId: null,
          detail: `the API is running; the worker needs a valid configuration first — ${this.validationSummary()}`,
        });
        return this.status();
      }
      await this.startWorker(repoRoot, project, guard);
      this.setStatus({ detail: null });
      return this.status();
    } catch (error) {
      if (error instanceof StartAborted || this.epoch !== epoch) {
        // A Stop owns the state now; do not overwrite it with an error from the abandoned start.
        return this.status();
      }
      const message = error instanceof Error ? error.message : String(error);
      this.log('app', message, 'stderr');
      this.setStatus({
        api: this.apiAlive() ? this.statusValue.api : 'error',
        worker: 'error',
        workerReady: false,
        detail: message,
      });
      throw error instanceof Error ? error : new Error(message);
    }
  }

  async stop(): Promise<ServiceStatus> {
    this.stopRequested = true;
    this.epoch += 1;
    const inFlight = this.starting;
    // A start blocked inside Docker must not make Stop hang; it aborts at its next guard.
    this.starting = null;
    if (inFlight !== null) {
      await Promise.race([inFlight.catch(() => undefined), wait(2_500)]);
    }
    const hadApi = this.api !== null;
    const exits = await Promise.all([this.stopChild('api'), this.stopChild('worker')]);
    this.api = null;
    this.worker = null;
    if (hadApi) {
      // A restart must not race the old listener: wait, briefly, for the port to be free.
      const started = Date.now();
      while (Date.now() - started < 5_000 && (await this.portAnswers())) {
        await wait(200);
      }
    }
    const detail =
      exits.every((exited) => exited)
        ? 'stopped'
        : 'the API/worker were asked to stop but one did not exit in time';
    this.setStatus({
      api: 'stopped',
      worker: 'stopped',
      apiHealthy: false,
      workerReady: false,
      projectId: null,
      startedAt: null,
      detail,
    });
    return this.status();
  }

  /** Stop only the worker; the API and containers stay up for read-only work. */
  async stopWorker(): Promise<ServiceStatus> {
    if (this.starting !== null) {
      throw new Error('wait for the stack start to finish before stopping the worker');
    }
    const exited = await this.stopChild('worker');
    this.worker = null;
    if (!exited) {
      this.setStatus({ worker: 'error', workerReady: false, detail: 'the worker did not exit in time' });
      throw new Error('the worker did not exit in time');
    }
    this.setStatus({
      worker: 'stopped',
      workerReady: false,
      projectId: null,
      detail: 'worker stopped; the API and containers are unchanged',
    });
    return this.status();
  }

  /** Stop, wait for the port to be released, then start again — the only restart the UI calls. */
  async restart(): Promise<ServiceStatus> {
    await this.stop();
    return this.start();
  }

  async restartWorker(): Promise<ServiceStatus> {
    const settings = this.deps.settings.get();
    const repoRoot = settings.repoRoot;
    if (repoRoot === null) {
      throw new Error('choose a repository first');
    }
    const project = this.deps.projects.active();
    if (project === null) {
      this.setStatus({ worker: 'stopped', workerReady: false, projectId: null, detail: 'choose a project first' });
      throw new Error('choose a project first');
    }
    const validation = this.workerValidation();
    if (Object.keys(validation).length > 0) {
      const message = this.validationSummary();
      this.setStatus({ worker: 'stopped', workerReady: false, detail: message });
      throw new Error(message);
    }
    this.epoch += 1;
    const epoch = this.epoch;
    this.stopRequested = false;
    await this.stopChild('worker');
    this.worker = null;
    this.setStatus({ worker: 'starting', workerReady: false, projectId: project.id, detail: 'restarting the worker' });
    try {
      if (settings.control.manageServices) {
        await this.composeUp(this.egressHosts().length > 0);
        if (this.epoch !== epoch) {
          return this.status();
        }
      }
      await this.startWorker(repoRoot, project, () => {
        if (this.epoch !== epoch) {
          throw new StartAborted();
        }
      });
      this.setStatus({ detail: null });
      return this.status();
    } catch (error) {
      if (error instanceof StartAborted) {
        return this.status();
      }
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus({ worker: 'error', workerReady: false, detail: message });
      throw new Error(message);
    }
  }

  /** Start Docker Desktop (or its engine) and wait, bounded, for `docker info` to answer. */
  async startDocker(): Promise<ServiceStatus> {
    const result = await this.docker.start();
    if (!result.ok) {
      this.setStatus({ docker: 'error', detail: result.detail });
      throw new Error(result.detail);
    }
    this.setStatus({ docker: 'available', detail: null });
    return this.status();
  }

  async openDockerDashboard(): Promise<void> {
    const result = await this.docker.openDashboard();
    if (!result.ok) {
      throw new Error(result.detail);
    }
  }

  async openComposeFile(): Promise<void> {
    const repoRoot = this.deps.settings.get().repoRoot;
    if (repoRoot === null) {
      throw new Error('choose a repository first');
    }
    const file = join(repoRoot, 'docker-compose.yml');
    if (!existsSync(file)) {
      throw new Error('this repository has no docker-compose.yml');
    }
    if (this.deps.openPath === undefined) {
      throw new Error('opening a file is not available in this build');
    }
    const failure = await this.deps.openPath(file);
    if (failure !== '') {
      throw new Error(failure);
    }
  }

  /** Stop the Compose containers only; the API and worker are separate. */
  async stopContainers(): Promise<ServiceStatus> {
    const repoRoot = this.deps.settings.get().repoRoot;
    if (repoRoot === null) {
      throw new Error('choose a repository first');
    }
    this.log('app', 'docker compose stop', 'stdout');
    const code = await this.runFixed('docker', ['compose', 'stop'], 'docker', repoRoot);
    if (code !== 0) {
      throw new Error('docker compose could not stop the containers; inspect the Docker log');
    }
    this.setStatus({ docker: 'available', detail: 'Docker containers stopped; the API/worker are unchanged' });
    return this.status();
  }

  /** Rebuild the API/worker bundle now, with a bounded build and its log. */
  async rebuildBackend(): Promise<ServiceStatus> {
    const repoRoot = this.deps.settings.get().repoRoot;
    if (repoRoot === null) {
      throw new Error('choose a repository first');
    }
    this.log('app', 'rebuilding the API/worker bundle', 'stdout');
    const code = await this.runFixed(
      this.packageManager(),
      this.buildArgs(),
      'app',
      repoRoot,
      process.env,
      600_000,
    );
    if (code !== 0) {
      throw new Error('the API/worker build failed; inspect the build log');
    }
    this.setStatus({ detail: 'backend rebuilt; restart the services to use it' });
    return this.status();
  }

  /** Poll Docker and the API health so a dead child is reported without an operator action. */
  startMonitoring(intervalMs = 5_000): void {
    if (this.monitor !== null) {
      return;
    }
    this.monitor = setInterval(() => {
      void this.refresh();
    }, intervalMs);
    this.monitor.unref?.();
  }

  stopMonitoring(): void {
    if (this.monitor !== null) {
      clearInterval(this.monitor);
      this.monitor = null;
    }
  }

  private async refresh(): Promise<void> {
    if (this.refreshing || this.starting !== null) {
      return;
    }
    this.refreshing = true;
    try {
      const control = controlOf(this.deps.settings.get());
      if (control.manageServices) {
        const engine = await this.docker.engineRunning();
        if (!engine) {
          const available = this.statusValue.docker === 'missing' ? false : await this.docker.available();
          this.setStatus({ docker: available ? 'error' : 'missing' });
        } else if (this.statusValue.docker !== 'available') {
          this.setStatus({ docker: 'available' });
        }
      }
      if (this.api !== null) {
        const healthy = await this.apiHealthy();
        this.setStatus({ apiHealthy: healthy, api: 'running' });
      } else if (this.statusValue.api === 'running') {
        this.setStatus({ api: 'error', apiHealthy: false, detail: 'the API process is not running' });
      }
    } finally {
      this.refreshing = false;
    }
  }

  private apiUrl(): string {
    const control = controlOf(this.deps.settings.get());
    const host = control.apiHost === '0.0.0.0' || control.apiHost === '::' ? '127.0.0.1' : control.apiHost;
    return `http://${host}:${String(control.apiPort)}`;
  }

  private apiAlive(): boolean {
    return this.api !== null && this.api.exitCode === null && !this.api.killed;
  }

  private workerAlive(): boolean {
    return this.worker !== null && this.worker.exitCode === null && !this.worker.killed;
  }

  /** True when something — ours or a stranger — answers the health route. */
  private async portAnswers(): Promise<boolean> {
    try {
      const response = await fetch(`${this.apiUrl()}/api/health`, {
        signal: AbortSignal.timeout(1_500),
      });
      await response.text().catch(() => '');
      return true;
    } catch {
      return false;
    }
  }

  private async apiHealthy(): Promise<boolean> {
    try {
      const response = await fetch(`${this.apiUrl()}/api/health`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (!response.ok) {
        return false;
      }
      const payload = (await response.json().catch(() => null)) as { instance?: unknown } | null;
      if (
        this.launchNonce !== null &&
        payload !== null &&
        typeof payload.instance === 'string' &&
        payload.instance !== this.launchNonce
      ) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  private async ensureDocker(): Promise<void> {
    if (!(await this.docker.available())) {
      this.setStatus({ docker: 'missing' });
      throw new Error(
        `Docker is not available. Install Docker Desktop, or disable “Manage services” and provide external database/redis URLs. ${this.docker.guidance()}`,
      );
    }
    if (!(await this.docker.engineRunning())) {
      this.setStatus({ docker: 'error', detail: 'Docker is installed but its engine is not running' });
      throw new Error(
        `Docker is installed but its engine is not running. Start Docker Desktop, wait for it to report ready, and try again. ${this.docker.guidance()}`,
      );
    }
    this.setStatus({ docker: 'available' });
  }

  private async composeUp(withEgress: boolean): Promise<void> {
    const repoRoot = this.deps.settings.get().repoRoot;
    if (repoRoot === null) {
      throw new Error('choose a repository first');
    }
    const services = ['postgres', 'redis', ...(withEgress ? ['egress-proxy'] : [])];
    this.log('app', `docker compose up -d --wait ${services.join(' ')}`, 'stdout');
    const env = { ...process.env, SANDBOX_EGRESS_HOSTS: this.egressHosts().join(',') };
    const waited = await this.runFixed(
      'docker',
      ['compose', 'up', '-d', '--wait', ...services],
      'docker',
      repoRoot,
      env,
    );
    let ready = waited === 0;
    if (!ready) {
      // An older Compose without `--wait` still starts the containers; readiness is then polled.
      const started = await this.runFixed(
        'docker',
        ['compose', 'up', '-d', ...services],
        'docker',
        repoRoot,
        env,
      );
      ready = started === 0 && (await this.waitForCompose(services, repoRoot, COMPOSE_READY_TIMEOUT_MS));
    } else {
      ready = await this.waitForCompose(services, repoRoot, 15_000);
    }
    if (!ready) {
      await this.captureComposeDiagnostics(repoRoot);
      throw new Error('Postgres/Redis did not become ready; inspect the Docker log');
    }
    this.setStatus({ docker: 'available' });
  }

  /** Compose `ps` health is the readiness signal; a service without a healthcheck counts as ready. */
  private async waitForCompose(
    services: readonly string[],
    repoRoot: string,
    timeoutMs: number,
  ): Promise<boolean> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const ps = await this.runCapture('docker', ['compose', 'ps', '--format', 'json'], {
        cwd: repoRoot,
      });
      if (ps.code === 0 && this.composeHealth(ps.stdout, services)) {
        return true;
      }
      await wait(1_500);
    }
    return false;
  }

  private composeHealth(raw: string, services: readonly string[]): boolean {
    const rows: { Service?: unknown; State?: unknown; Health?: unknown }[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const text = line.trim();
      if (text === '') {
        continue;
      }
      try {
        const parsed: unknown = JSON.parse(text);
        const entries: unknown[] = Array.isArray(parsed) ? (parsed as unknown[]) : [parsed];
        for (const entry of entries) {
          if (entry !== null && typeof entry === 'object') {
            rows.push(entry);
          }
        }
      } catch {
        return false;
      }
    }
    return services.every((service) => {
      const row = rows.find((entry) => entry.Service === service);
      if (row === undefined) {
        return false;
      }
      if (row.State !== 'running') {
        return false;
      }
      return typeof row.Health !== 'string' || row.Health === '' || row.Health === 'healthy';
    });
  }

  private async captureComposeDiagnostics(repoRoot: string): Promise<void> {
    const result = await this.runCapture('docker', ['compose', 'logs', '--tail', '80'], {
      cwd: repoRoot,
      timeoutMs: 30_000,
    });
    const text = `${result.stdout}\n${result.stderr}`.trim();
    if (text !== '') {
      this.log('docker', text, result.code === 0 ? 'stdout' : 'stderr');
    }
  }

  private async ensureBuilt(repoRoot: string, force: boolean): Promise<void> {
    const apiEntry = nodePath(repoRoot, join('apps', 'api', 'dist', 'main.js'));
    const workerEntry = nodePath(repoRoot, join('apps', 'worker', 'dist', 'main.js'));
    if (!force && existsSync(apiEntry) && existsSync(workerEntry)) {
      return;
    }
    this.log(
      'app',
      force ? 'building the workspace on request' : 'API/worker dist is missing; building the workspace',
      'stdout',
    );
    const code = await this.runFixed(
      this.packageManager(),
      this.buildArgs(),
      'app',
      repoRoot,
      process.env,
      600_000,
    );
    if (code !== 0 || !existsSync(apiEntry) || !existsSync(workerEntry)) {
      throw new Error('the API/worker build failed; inspect the build log');
    }
  }

  private packageManager(): string {
    return process.platform === 'win32' ? (process.env.ComSpec ?? 'cmd.exe') : 'pnpm';
  }

  private buildArgs(): string[] {
    return process.platform === 'win32' ? ['/d', '/s', '/c', 'pnpm build'] : ['build'];
  }

  private apiEnv(): NodeJS.ProcessEnv {
    const control = controlOf(this.deps.settings.get());
    const token = this.deps.secrets.ensureApiToken();
    const env: NodeJS.ProcessEnv = { ...process.env };
    env.DATABASE_URL = control.databaseUrl;
    env.REDIS_URL = control.redisUrl;
    env.API_TOKEN = token;
    env.API_PORT = String(control.apiPort);
    env.API_HOST = control.apiHost;
    env.API_OPERATOR = control.apiOperator;
    env.API_OPERATOR_ROLES = control.apiRoles.join(',');
    return env;
  }

  private async startApi(repoRoot: string, guard: () => void): Promise<void> {
    if (this.apiAlive()) {
      return;
    }
    if (await this.portAnswers()) {
      throw new Error(
        `another process is already answering ${this.apiUrl()}. Stop it, or choose a different API port in Settings → Services.`,
      );
    }
    guard();
    const entry = nodePath(repoRoot, join('apps', 'api', 'dist', 'main.js'));
    this.launchNonce = randomUUID();
    this.log('app', `starting API on ${this.apiUrl()}`, 'stdout');
    const child = this.spawnNode(entry, { ...this.apiEnv(), API_INSTANCE_ID: this.launchNonce }, repoRoot);
    this.api = child;
    this.attachLogs(child, 'api');
    child.on('exit', (code) => {
      if (this.api !== child) {
        return;
      }
      this.api = null;
      if (!this.stopRequested) {
        this.setStatus({
          api: 'error',
          apiHealthy: false,
          detail: `API exited with code ${String(code)}; inspect the API log`,
        });
      }
    });
    const healthy = await this.waitForApi(API_READY_TIMEOUT_MS, guard);
    if (!healthy) {
      throw new Error('the API did not become healthy; inspect the API log');
    }
    this.setStatus({ api: 'running', apiHealthy: true, startedAt: new Date().toISOString() });
  }

  private stoppingNow(): boolean {
    return this.stopRequested;
  }

  private async startWorker(repoRoot: string, project: Project, guard: () => void): Promise<void> {
    if (this.workerAlive() && this.statusValue.workerReady && this.statusValue.projectId === project.id) {
      return;
    }
    const entry = nodePath(repoRoot, join('apps', 'worker', 'dist', 'main.js'));
    const env = this.workerEnv(project);
    this.log('app', `starting worker for project '${project.name}'`, 'stdout');
    const child = this.spawnNode(entry, env, repoRoot);
    this.worker = child;
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (error: Error | null): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        if (error === null) {
          resolve();
        } else {
          reject(error);
        }
      };
      const timer = setTimeout(() => {
        finish(
          new Error(
            'the worker did not report "worker ready"; inspect the worker log for its boot error',
          ),
        );
      }, WORKER_READY_TIMEOUT_MS);
      this.attachLogs(child, 'worker', (line) => {
        if (line.includes('worker ready')) {
          finish(null);
        }
      });
      child.on('exit', (code) => {
        if (this.worker !== child) {
          return;
        }
        this.worker = null;
        if (!this.stoppingNow()) {
          this.setStatus({
            worker: 'error',
            workerReady: false,
            detail: `worker exited with code ${String(code)}; inspect the worker log`,
          });
        }
        finish(
          new Error(`the worker exited during startup with code ${String(code)}; inspect the worker log`),
        );
      });
      child.on('error', (error) => {
        finish(new Error(`the worker could not be started: ${error.message}`));
      });
    });
    guard();
    this.setStatus({
      worker: 'running',
      workerReady: true,
      projectId: project.id,
      startedAt: new Date().toISOString(),
    });
  }

  private workerEnv(project: Project): NodeJS.ProcessEnv {
    const settings = this.deps.settings.get();
    const control = controlOf(settings);
    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    env.DATABASE_URL = control.databaseUrl;
    env.REDIS_URL = control.redisUrl;
    env.POLICY_ALLOWED_ACTIONS = control.policyAllowedActions.join(',');
    env.POLICY_DECISIONS = 'persist';
    env.AGENT_PATH_ROOT = join(project.root, '.buildasaas');
    env.AGENT_PATH_PROJECT_ROOTS = JSON.stringify(Object.fromEntries(
      this.deps.projects.list().map((entry) => [entry.id, join(entry.root, '.buildasaas')]),
    ));
    env.AGENT_PATH_IMAGE = control.agentImage;
    env.AGENT_PATH_CHECKS = jsonChecks(control.agentChecks);
    if (control.agentAcceptance === null) {
      setOrDelete(env, 'AGENT_PATH_ACCEPTANCE', null);
    } else {
      env.AGENT_PATH_ACCEPTANCE = jsonChecks(control.agentAcceptance);
    }
    env.AGENT_PATH_EGRESS = control.agentEgress.join(',');
    setOrDelete(env, 'AGENT_PATH_INSTALL', control.agentInstall === null ? null : JSON.stringify(control.agentInstall));
    env.AGENT_PATH_INSTALL_EGRESS = control.agentInstall === null ? '' : control.agentInstallEgress.join(',');
    env.AGENT_PATH_INSTALL_ALLOWLIST = control.agentInstall === null ? '' : control.agentInstallAllowlist.join(',');
    env.AGENT_PATH_MAX_REVISIONS = String(control.maxRevisions);
    env.AGENT_PATH_MAX_TOKENS = String(control.maxTokens);
    env.AGENT_PATH_ORCHESTRATION = control.orchestration;
    env.AGENT_PATH_CODER_FAMILY = control.model.family;
    env.AGENT_PATH_REVIEWER_FAMILY = control.reviewModel.family || control.model.family;
    setOrDelete(env, 'AGENT_PATH_BUDGET_USD', control.runBudgetUsd === null ? null : String(control.runBudgetUsd));
    if (control.researchEnabled) {
      env.RESEARCH_PATH = '1';
    } else {
      delete env.RESEARCH_PATH;
    }
    // Research sources: the agent finds its own unless a supplied list is used. DuckDuckGo needs no key,
    // so `SEARCH_PROVIDER=auto` works on a fresh install; a Brave/Tavily key is optional and unrelated to
    // the model key.
    env.SEARCH_PROVIDER = control.searchProvider;
    setOrDelete(env, 'SEARCH_API_KEY', this.deps.secrets.get('searchApiKey'));
    env.SEARCH_ALLOW_FALLBACK = control.searchAllowFallback ? '1' : '0';
    env.SEARCH_DUCKDUCKGO = control.searchDuckduckgoEnabled ? '1' : '0';
    env.RESEARCH_MAX_SOURCES = String(control.researchMaxSources);
    setOrDelete(env, 'RESEARCH_TIMEFRAME', control.researchTimeframe);
    setOrDelete(env, 'RESEARCH_INCLUDE_DOMAINS', control.researchIncludeDomains.join(','));
    setOrDelete(env, 'RESEARCH_EXCLUDE_DOMAINS', control.researchExcludeDomains.join(','));
    env.RESEARCH_MAX_QUERIES = String(control.researchMaxQueries);
    env.RESEARCH_MAX_ROUNDS = String(control.researchMaxRounds);
    env.RESEARCH_PER_HOST = String(control.researchPerHost);
    // The research discovery record and the report live beside the run, under the agent-path root.
    env.RESEARCH_ARTIFACT_ROOT = join(project.root, '.buildasaas');
    const hosts = this.egressHosts();
    if (hosts.length > 0) {
      env.SANDBOX_EGRESS_NETWORK = 'buildasaas-egress';
      env.SANDBOX_EGRESS_PROXY = 'http://egress-proxy:3128';
      env.SANDBOX_EGRESS_HOSTS = hosts.join(',');
    } else {
      delete env.SANDBOX_EGRESS_NETWORK;
      delete env.SANDBOX_EGRESS_PROXY;
      delete env.SANDBOX_EGRESS_HOSTS;
    }

    const modelKey = this.keyFor(control.model.provider, false);
    if (modelKey !== null && control.model.baseUrl !== '' && control.model.model !== '') {
      env.MODEL_API_KEY = modelKey;
      env.MODEL_PROVIDER = control.model.provider;
      env.MODEL_BASE_URL = control.model.baseUrl;
      env.MODEL_NAME = control.model.model;
      env.MODEL_FAMILY = control.model.family;
      setOrDelete(env, 'MODEL_PRICE_IN', control.model.priceIn === null ? null : String(control.model.priceIn));
      setOrDelete(env, 'MODEL_PRICE_OUT', control.model.priceOut === null ? null : String(control.model.priceOut));
      setOrDelete(env, 'MODEL_PRICE_CACHED_IN', control.model.priceCachedIn === null ? null : String(control.model.priceCachedIn));
    } else {
      for (const name of ['MODEL_API_KEY', 'MODEL_PROVIDER', 'MODEL_BASE_URL', 'MODEL_NAME', 'MODEL_FAMILY', 'MODEL_PRICE_IN', 'MODEL_PRICE_OUT', 'MODEL_PRICE_CACHED_IN']) {
        delete env[name];
      }
    }

    const review = control.reviewModel;
    const reviewKey = this.keyFor(review.provider, true);
    if (reviewKey !== null && review.baseUrl !== '' && review.model !== '') {
      env.REVIEW_MODEL_API_KEY = reviewKey;
      env.REVIEW_MODEL_PROVIDER = review.provider;
      env.REVIEW_MODEL_BASE_URL = review.baseUrl;
      env.REVIEW_MODEL_NAME = review.model;
      env.REVIEW_MODEL_FAMILY = review.family;
      setOrDelete(env, 'REVIEW_MODEL_PRICE_IN', review.priceIn === null ? null : String(review.priceIn));
      setOrDelete(env, 'REVIEW_MODEL_PRICE_OUT', review.priceOut === null ? null : String(review.priceOut));
      setOrDelete(env, 'REVIEW_MODEL_PRICE_CACHED_IN', review.priceCachedIn === null ? null : String(review.priceCachedIn));
    } else {
      for (const name of ['REVIEW_MODEL_API_KEY', 'REVIEW_MODEL_PROVIDER', 'REVIEW_MODEL_BASE_URL', 'REVIEW_MODEL_NAME', 'REVIEW_MODEL_FAMILY', 'REVIEW_MODEL_PRICE_IN', 'REVIEW_MODEL_PRICE_OUT', 'REVIEW_MODEL_PRICE_CACHED_IN']) {
        delete env[name];
      }
    }

    const providerKeys: [string, string | null][] = [
      ['ANTHROPIC_API_KEY', this.deps.secrets.get('anthropicApiKey')],
      ['OPENAI_API_KEY', this.deps.secrets.get('openaiApiKey')],
      ['GOOGLE_API_KEY', this.deps.secrets.get('googleApiKey')],
    ];
    for (const [name, value] of providerKeys) {
      setOrDelete(env, name, value);
    }
    if (control.costCapUsd !== null) {
      env.MODEL_COST_CAP_USD = String(control.costCapUsd);
    } else {
      delete env.MODEL_COST_CAP_USD;
    }
    return env;
  }

  /** The same constraints the worker enforces at boot, checked here first. */
  private workerValidation(): Record<string, string> {
    const control = controlOf(this.deps.settings.get());
    return validateWorkerSettings(control, {
      model: this.keyFor(control.model.provider, false) !== null,
      reviewModel: this.keyFor(control.reviewModel.provider, true) !== null,
      search: this.deps.secrets.get('searchApiKey') !== null,
    });
  }

  private validationSummary(): string {
    const errors = this.workerValidation();
    const first = Object.entries(errors).slice(0, 3);
    return first.map(([field, message]) => `${field}: ${message}`).join(' ');
  }

  private modelConfigured(control: ReturnType<typeof controlOf>): boolean {
    return Object.keys(
      validateWorkerSettings(control, {
        model: this.keyFor(control.model.provider, false) !== null,
        reviewModel: this.keyFor(control.reviewModel.provider, true) !== null,
      search: this.deps.secrets.get('searchApiKey') !== null,
      }),
    ).length === 0;
  }

  private egressHosts(): string[] {
    const control = this.deps.settings.get().control;
    return [...new Set([...control.agentEgress, ...(control.agentInstall === null ? [] : control.agentInstallEgress)])];
  }

  private keyFor(provider: string, review: boolean): string | null {
    if (review) {
      const specific = this.deps.secrets.get('reviewModelApiKey');
      if (specific !== null) {
        return specific;
      }
    }
    const generic = this.deps.secrets.get('modelApiKey');
    if (generic !== null) {
      return generic;
    }
    switch (provider.toLowerCase()) {
      case 'openai':
        return this.deps.secrets.get('openaiApiKey');
      case 'anthropic':
        return this.deps.secrets.get('anthropicApiKey');
      case 'google':
        return this.deps.secrets.get('googleApiKey');
      default:
        return null;
    }
  }

  private spawnNode(entry: string, env: NodeJS.ProcessEnv, cwd: string): ChildProcess {
    return spawn(process.execPath, [entry], {
      cwd,
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  private attachLogs(
    child: ChildProcess,
    source: 'api' | 'worker',
    onLine?: (line: string) => void,
  ): void {
    const forward = (stream: 'stdout' | 'stderr') => (chunk: Buffer): void => {
      const text = chunk.toString('utf8');
      this.log(source, text, stream);
      if (onLine !== undefined) {
        for (const line of text.split(/\r?\n/)) {
          if (line.trim() !== '') {
            onLine(line);
          }
        }
      }
    };
    child.stdout?.on('data', forward('stdout'));
    child.stderr?.on('data', forward('stderr'));
  }

  private async waitForApi(timeoutMs: number, guard?: () => void): Promise<boolean> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (guard !== undefined) {
        guard();
      }
      if (this.api !== null && this.api.exitCode !== null) {
        return false;
      }
      try {
        const response = await fetch(`${this.apiUrl()}/api/health`, { signal: AbortSignal.timeout(1_500) });
        if (response.ok) {
          const payload = (await response.json().catch(() => null)) as { instance?: unknown } | null;
          if (
            this.launchNonce !== null &&
            payload !== null &&
            typeof payload.instance === 'string' &&
            payload.instance !== this.launchNonce
          ) {
            throw new Error(
              `another process is answering ${this.apiUrl()}; it is not the API this app started`,
            );
          }
          return true;
        }
      } catch (error) {
        if (error instanceof Error && error.message.includes('another process')) {
          throw error;
        }
        // Not up yet.
      }
      await wait(500);
    }
    return false;
  }

  private async runFixed(
    executable: string,
    args: string[],
    source: ServiceLog['source'],
    cwd?: string,
    env: NodeJS.ProcessEnv = process.env,
    timeoutMs = 120_000,
  ): Promise<number> {
    const result = await this.runCapture(
      executable,
      args,
      { ...(cwd === undefined ? {} : { cwd }), env, timeoutMs },
      source,
    );
    return result.code;
  }

  /** Run a command to completion, stream its output to the log and return the captured text. */
  private runCapture(
    executable: string,
    args: string[],
    options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } | undefined,
    source: ServiceLog['source'] = 'app',
  ): Promise<CommandResult> {
    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;
      const child = spawn(executable, args, {
        cwd: options?.cwd ?? this.deps.settings.get().repoRoot ?? process.cwd(),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: options?.env ?? process.env,
      });
      const timer = setTimeout(() => {
        if (!settled) {
          child.kill();
        }
      }, options?.timeoutMs ?? 120_000);
      const finish = (code: number): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      };
      child.stdout?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stdout += text;
        this.log(source, text, 'stdout');
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stderr += text;
        this.log(source, text, 'stderr');
      });
      child.on('error', (error) => {
        stderr += error.message;
        finish(1);
      });
      child.on('close', (code) => finish(code ?? 1));
    });
  }

  /** Kill a child and wait for its `exit`; false means it did not exit within the bound. */
  private async stopChild(source: 'api' | 'worker'): Promise<boolean> {
    const child = source === 'api' ? this.api : this.worker;
    if (child === null) {
      return true;
    }
    if (child.exitCode !== null) {
      return true;
    }
    this.log('app', `stopping ${source}`, 'stdout');
    const exited = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 10_000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve(true);
      });
    });
    child.kill();
    const result = await exited;
    if (source === 'api') {
      this.api = null;
    } else {
      this.worker = null;
    }
    return result;
  }

  private log(source: ServiceLog['source'], text: string, stream: ServiceLog['stream']): void {
    const clean = text.replace(ANSI, '');
    for (const line of clean.split(/\r?\n/)) {
      if (line.trim() === '') {
        continue;
      }
      const entry: ServiceLog = { source, stream, text: line, at: new Date().toISOString() };
      this.logs.push(entry);
      if (this.logs.length > MAX_LOGS) {
        this.logs = this.logs.slice(-MAX_LOGS);
      }
      this.deps.send('services:log', entry);
    }
  }

  private setStatus(patch: Partial<ServiceStatus>): void {
    const next = { ...this.statusValue, ...patch };
    const changed = (Object.keys(patch) as (keyof ServiceStatus)[]).some(
      (key) => key !== 'updatedAt' && this.statusValue[key] !== next[key],
    );
    this.statusValue = {
      ...next,
      updatedAt: changed ? new Date().toISOString() : this.statusValue.updatedAt,
    };
    if (changed) {
      this.deps.send('services:status', this.status());
    }
  }
}
