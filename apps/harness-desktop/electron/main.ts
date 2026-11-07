import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcessByStdio } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { app, BrowserWindow, Menu, dialog, ipcMain, session, shell } from 'electron';
import type { MenuItemConstructorOptions } from 'electron';

import {
  EMPTY_LIBRARY,
  cueRelevance,
  readHarnessLibrary,
  renderLibrary,
  selectLibraryEntries,
  writeHarnessLibrary,
} from '@buildasaas/benchmark/harness-library';

import type {
  AppInfo,
  ChatConfirmRequest,
  ChatSendRequest,
  CliEvent,
  CliExit,
  CliRunInfo,
  CliRunRequest,
  ControlCreateRunInput,
  DetectedRepo,
  HarnessComposeRequest,
  LibrarySelection,
  LibraryView,
  RepoSnapshot,
  SecretName,
  SecretRotation,
  Settings,
} from '../shared/ipc.js';
import { validateApiToken } from '../shared/control-validation.js';
import type { Run } from '@buildasaas/contracts';
import { loadArtifacts, readArtifactFile } from './artifacts.js';
import { ChatService } from './chat.js';
import { buildCommand } from './commands.js';
import { ControlService } from './control.js';
import { compose, snapshotOf, writeStarter } from './harness.js';
import { fetchProviderModels, testProviderRoute } from './model-catalog.js';
import { PathGuard } from './paths.js';
import { ProjectStore } from './projects.js';
import { buildReference } from './reference.js';
import { inside, workspaceFor } from './run-paths.js';
import { loadRun, scanRuns } from './runs.js';
import { testSearchProvider } from './search-test.js';
import { SecretStore } from './secrets.js';
import { ServiceManager } from './services.js';
import { SettingsStore } from './settings.js';

const userDataOverride = process.env.HARNESS_STUDIO_USER_DATA?.trim();
if (userDataOverride !== undefined && userDataOverride !== '') {
  app.setPath('userData', userDataOverride);
}

const here = dirname(fileURLToPath(import.meta.url));
const rendererFile = join(here, '..', '..', 'renderer', 'index.html');
const preloadFile = join(here, 'preload.cjs');
const DEV_URL = process.env.HARNESS_STUDIO_DEV_URL;
const isDev = !app.isPackaged;

let mainWindow: BrowserWindow | null = null;
let settings: SettingsStore;
let secrets: SecretStore;
let projects: ProjectStore;
let services: ServiceManager;
let control: ControlService;
let chat: ChatService;
const guard = new PathGuard();

interface ActiveRun {
  key: string;
  info: CliRunInfo;
  child: ChildProcessByStdio<null, Readable, Readable>;
  timer: NodeJS.Timeout;
  bytes: number;
  truncated: boolean;
}

const active = new Map<string, ActiveRun>();
let sequence = 0;

function send(channel: string, payload: unknown): void {
  if (mainWindow !== null && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function git(root: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

function looksLikeRepo(path: string): boolean {
  return (
    existsSync(join(path, 'package.json')) &&
    existsSync(join(path, 'benchmark')) &&
    existsSync(join(path, 'apps'))
  );
}

function findRepoRoot(start: string): string | null {
  let current = resolve(start);
  for (let depth = 0; depth < 8; depth += 1) {
    if (looksLikeRepo(current)) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return null;
}

function inspectRepo(root: string): RepoSnapshot {
  const path = resolve(root);
  if (!looksLikeRepo(path)) {
    throw new Error('not a BUILDASAAS checkout: package.json, benchmark/ and apps/ are required');
  }
  let packageManager: string | null = null;
  try {
    const parsed = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8')) as {
      packageManager?: unknown;
    };
    if (typeof parsed.packageManager === 'string') {
      packageManager = parsed.packageManager;
    }
  } catch {
    packageManager = null;
  }
  const status = git(path, ['status', '--porcelain']);
  return {
    root: path,
    name: basename(path),
    branch: git(path, ['rev-parse', '--abbrev-ref', 'HEAD']),
    commit: git(path, ['rev-parse', '--short', 'HEAD']),
    dirty: status !== null && status !== '',
    packageManager,
    nodeVersion: process.version,
    hasPackageJson: true,
    hasBenchmark: true,
    hasApps: true,
    benchmarkCli: existsSync(join(path, 'benchmark', 'dist', 'cli.js')),
  };
}

function allowedRepoRoot(): string {
  const root = settings.get().repoRoot;
  if (root === null) {
    throw new Error('no repository is selected');
  }
  guard.allow(root);
  return root;
}

/**
 * A settings patch is a slice, not a document: only the keys the operator changed are merged, and the
 * active project stays owned by the project store. A stale Settings draft can no longer overwrite a
 * project change made in another screen.
 */
function mergeSettingsPatch(current: Settings, patch: Partial<Settings>): Settings {
  const { control, ...rest } = patch;
  const merged: Settings = { ...current, ...rest };
  if (control !== undefined) {
    merged.control = {
      ...current.control,
      ...control,
      activeProjectId: projects.active()?.id ?? null,
    };
  } else {
    merged.control = { ...current.control, activeProjectId: projects.active()?.id ?? null };
  }
  return merged;
}

function providerKeyForSlot(slot: 'model' | 'reviewModel'): string | null {
  const config = slot === 'reviewModel' ? settings.get().control.reviewModel : settings.get().control.model;
  return providerKeyFor(config.provider, slot === 'reviewModel');
}

function resultsRootOf(override?: string): string {
  const root = allowedRepoRoot();
  const configured = settings.get().resultsDir;
  const dir = override ?? configured ?? join(root, 'benchmark', '.out');
  return guard.resolve(dir);
}

function libraryView(file: string): LibraryView {
  const library = readHarnessLibrary(guard.resolve(file));
  return { path: file, entries: [...library.entries], rendered: renderLibrary(library) };
}

function librarySelection(
  file: string,
  task: { id: string; set: string; description: string },
): LibrarySelection[] {
  const library = readHarnessLibrary(guard.resolve(file));
  return selectLibraryEntries(library, task).map((entry) => ({
    entry,
    relevance: cueRelevance(entry.experience.cue, `${task.id} ${task.description}`),
  }));
}

function startCli(request: CliRunRequest): CliRunInfo {
  const root = allowedRepoRoot();
  const built = buildCommand(request, { repoRoot: root, guard });
  const key = `${built.id}:${JSON.stringify(request.args ?? {})}`;
  for (const run of active.values()) {
    if (run.key === key) {
      return run.info;
    }
  }
  sequence += 1;
  const id = `run-${String(Date.now())}-${String(sequence)}`;
  const info: CliRunInfo = {
    id,
    command: built.id,
    label: built.label,
    startedAt: new Date().toISOString(),
  };
  const child = spawn(built.executable, built.args, {
    cwd: built.cwd,
    env: built.env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const started = Date.now();
  const record: ActiveRun = {
    key,
    info,
    child,
    bytes: 0,
    truncated: false,
    timer: setTimeout(() => {
      record.truncated = true;
      send('cli:event', {
        id,
        stream: 'stderr',
        text: `[harness-studio] command timed out after ${String(Math.round(built.timeoutMs / 1000))}s; stopping it\n`,
        at: new Date().toISOString(),
      } satisfies CliEvent);
      child.kill();
    }, built.timeoutMs),
  };
  active.set(id, record);

  const emit = (stream: 'stdout' | 'stderr', chunk: Buffer): void => {
    if (record.truncated) {
      return;
    }
    record.bytes += chunk.byteLength;
    if (record.bytes > 2 * 1024 * 1024) {
      record.truncated = true;
      send('cli:event', {
        id,
        stream: 'stderr',
        text: '\n[harness-studio] output exceeded 2 MB; further output was not recorded\n',
        at: new Date().toISOString(),
      } satisfies CliEvent);
      return;
    }
    const text = chunk
      .toString('utf8')
      .replace(/\u001b\[[0-9;]*m/g, '')
      .replace(/\r\n/g, '\n');
    if (text !== '') {
      send('cli:event', {
        id,
        stream,
        text,
        at: new Date().toISOString(),
      } satisfies CliEvent);
    }
  };
  child.stdout.on('data', (chunk: Buffer) => emit('stdout', chunk));
  child.stderr.on('data', (chunk: Buffer) => emit('stderr', chunk));
  child.on('error', (error) => {
    clearTimeout(record.timer);
    record.truncated = true;
    send('cli:event', {
      id,
      stream: 'stderr',
      text: `[harness-studio] could not start the command: ${error.message}\n`,
      at: new Date().toISOString(),
    } satisfies CliEvent);
  });
  child.on('close', (code, signal) => {
    clearTimeout(record.timer);
    active.delete(id);
    send('cli:exit', {
      id,
      code,
      signal,
      durationMs: Date.now() - started,
      truncated: record.truncated,
    } satisfies CliExit);
  });
  return info;
}

function providerKeyFor(provider: string, review: boolean): string | null {
  if (review) {
    const specific = secrets.get('reviewModelApiKey');
    if (specific !== null) {
      return specific;
    }
  }
  const generic = secrets.get('modelApiKey');
  if (generic !== null) {
    return generic;
  }
  switch (provider.toLowerCase()) {
    case 'openai':
      return secrets.get('openaiApiKey');
    case 'anthropic':
      return secrets.get('anthropicApiKey');
    case 'google':
      return secrets.get('googleApiKey');
    default:
      return null;
  }
}

function installIpc(): void {
  ipcMain.handle('settings:get', () => settings.get());
  ipcMain.handle('settings:save', (_event, patch: Partial<Settings>) => {
    const current = settings.get();
    if (patch.repoRoot !== undefined && patch.repoRoot !== null) {
      const snapshot = inspectRepo(patch.repoRoot);
      guard.allow(snapshot.root);
    }
    for (const value of [patch.harnessDir, patch.resultsDir, patch.libraryFile]) {
      if (value !== undefined && value !== null) {
        guard.resolve(value);
      }
    }
    return settings.update(mergeSettingsPatch(current, patch));
  });

  ipcMain.handle('secrets:status', () => secrets.status());
  ipcMain.handle('secrets:set', (_event, name: SecretName, value: string) => {
    if (name === 'apiToken') {
      const problem = validateApiToken(value.trim() === '' ? null : value);
      if (problem !== null) {
        throw new Error(problem);
      }
    }
    return secrets.set(name, value);
  });
  ipcMain.handle('secrets:clear', (_event, name: SecretName) => {
    if (name === 'apiToken') {
      throw new Error('the local API token cannot be cleared on its own; use “Rotate API token”');
    }
    return secrets.clear(name);
  });
  ipcMain.handle('secrets:rotate-api-token', async (): Promise<SecretRotation> => {
    secrets.clear('apiToken');
    secrets.ensureApiToken();
    const wasRunning = services.status().api === 'running';
    if (wasRunning) {
      await services.restart();
    }
    return {
      status: secrets.status(),
      restarted: wasRunning,
      detail: wasRunning
        ? 'The API token was rotated and the local API restarted with it.'
        : 'The API token was rotated. It takes effect the next time the API starts.',
    };
  });

  ipcMain.handle('services:status', () => services.status());
  ipcMain.handle('services:start', () => services.start());
  ipcMain.handle('services:stop', () => services.stop());
  ipcMain.handle('services:restart', () => services.restart());
  ipcMain.handle('services:restart-worker', () => services.restartWorker());
  ipcMain.handle('services:stop-worker', () => services.stopWorker());
  ipcMain.handle('services:stop-containers', () => services.stopContainers());
  ipcMain.handle('services:rebuild-backend', () => services.rebuildBackend());
  ipcMain.handle('services:start-docker', () => services.startDocker());
  ipcMain.handle('services:open-docker', () => services.openDockerDashboard());
  ipcMain.handle('services:open-compose', () => services.openComposeFile());
  ipcMain.handle('services:logs', () => services.logsList());
  ipcMain.handle('services:clear-logs', () => {
    services.clearLogs();
  });

  ipcMain.handle('control:health', () => control.health());
  ipcMain.handle('control:list-runs', (_event, filter?: { status?: Run['status']; limit?: number }) =>
    control.listRuns(filter ?? {}),
  );
  ipcMain.handle('control:get-run', (_event, runId: string) => control.getRun(runId));
  ipcMain.handle('control:events', (_event, runId: string) => control.events(runId));
  ipcMain.handle('control:approvals-for-run', (_event, runId: string) => control.approvalsForRun(runId));
  ipcMain.handle('control:pending-approvals', () => control.pendingApprovals());
  ipcMain.handle('control:decide', (_event, approvalId: string, body: Parameters<typeof control.decide>[1]) =>
    control.decide(approvalId, body),
  );
  ipcMain.handle('control:governance', () => control.governance());
  ipcMain.handle('control:kill-switches', () => control.killSwitches());
  ipcMain.handle(
    'control:set-kill-switch',
    (_event, body: Parameters<typeof control.setKillSwitch>[0]) => control.setKillSwitch(body),
  );
  ipcMain.handle('control:alerts', (_event, filter?: { unacked?: boolean }) => control.alerts(filter ?? {}));
  ipcMain.handle('control:ack-alert', (_event, seq: number) => control.ackAlert(seq));
  ipcMain.handle(
    'models:list',
    async (_event, slot: 'model' | 'reviewModel', requestedBaseUrl?: string) => {
      const control = settings.get().control;
      const config = slot === 'reviewModel' ? control.reviewModel : control.model;
      const normalized = (value: string): string => value.trim().replace(/\/+$/, '');
      const base = normalized(
        requestedBaseUrl === undefined || requestedBaseUrl.trim() === ''
          ? config.baseUrl
          : requestedBaseUrl,
      );
      if (base === '') {
        throw new Error('Set and save the provider Base URL first.');
      }
      const savedBase = normalized(config.baseUrl);
      if (base !== savedBase && base !== 'https://api.commandcode.ai/provider') {
        throw new Error('Save this provider Base URL before fetching models.');
      }
      const key = providerKeyFor(config.provider, slot === 'reviewModel');
      if (key === null) {
        throw new Error('Save the API key for this route first.');
      }
      return fetchProviderModels(base, key);
    },
  );
  ipcMain.handle('models:test', async (_event, slot: 'model' | 'reviewModel') => {
    const config = slot === 'reviewModel' ? settings.get().control.reviewModel : settings.get().control.model;
    const key = providerKeyForSlot(slot);
    if (key === null) {
      throw new Error('Save the API key for this route first.');
    }
    return testProviderRoute(config, key);
  });
  ipcMain.handle('research:test-search', () =>
    testSearchProvider(settings.get().control, secrets.get('searchApiKey')),
  );
  ipcMain.handle('control:create-run', async (_event, input: ControlCreateRunInput) => {
    const project = projects.get(input.projectId);
    guard.allow(project.root);
    const current = settings.get();
    if (current.control.activeProjectId !== project.id) {
      projects.setActive(project.id);
      settings.update({ control: { ...current.control, activeProjectId: project.id } });
    }
    if (!(await control.health())) {
      const started = await services.start();
      if (started.api !== 'running') {
        throw new Error(started.detail ?? 'the local API is not running');
      }
    }
    const serviceState = services.status();
    if (
      serviceState.api !== 'running' ||
      serviceState.worker !== 'running' ||
      serviceState.projectId !== project.id
    ) {
      const restarted = await services.restartWorker();
      if (restarted.worker !== 'running' || restarted.projectId !== project.id) {
        throw new Error(restarted.detail ?? 'the local worker is not ready for this project');
      }
    }
    return control.createRun(input);
  });

  ipcMain.handle('projects:list', () => projects.list());
  ipcMain.handle('projects:choose-folder', async () => {
    const picked = await dialog.showOpenDialog({
      title: 'Choose an empty project folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || picked.filePaths[0] === undefined) {
      return null;
    }
    guard.allow(picked.filePaths[0]);
    return picked.filePaths[0];
  });
  ipcMain.handle('projects:create', (_event, input: { name: string; root: string; initGit: boolean }) => {
    const root = guard.resolve(input.root);
    const project = projects.create({ ...input, root });
    guard.allow(project.root);
    const current = settings.get();
    if (project.status === 'active') {
      settings.update({ control: { ...current.control, activeProjectId: project.id } });
    }
    // The worker is not restarted implicitly: a run in flight belongs to the project it started in.
    return project;
  });
  ipcMain.handle('projects:set-active', (_event, projectId: string) => {
    const project = projects.get(projectId);
    guard.allow(project.root);
    const updated = projects.setActive(project.id);
    const current = settings.get();
    settings.update({ control: { ...current.control, activeProjectId: project.id } });
    return updated;
  });
  ipcMain.handle('projects:rename', (_event, projectId: string, name: string) =>
    projects.rename(projectId, name),
  );
  ipcMain.handle('projects:archive', (_event, projectId: string) => {
    const archived = projects.archive(projectId);
    const current = settings.get();
    settings.update({ control: { ...current.control, activeProjectId: projects.active()?.id ?? null } });
    return archived;
  });
  ipcMain.handle('projects:unregister', (_event, projectId: string) => {
    projects.unregister(projectId);
    const current = settings.get();
    settings.update({ control: { ...current.control, activeProjectId: projects.active()?.id ?? null } });
  });
  ipcMain.handle('projects:open', (_event, projectId: string) => projects.get(projectId).root);
  ipcMain.handle('projects:runs', (_event, projectId: string) => projects.runs(projectId));
  ipcMain.handle('projects:preview-promotion', (_event, projectId: string, runId: string) => {
    const project = projects.get(projectId);
    guard.resolve(project.root);
    return projects.previewPromotion(project.id, runId);
  });
  ipcMain.handle('projects:promote', (_event, projectId: string, runId: string, overwrite?: boolean) => {
    const project = projects.get(projectId);
    guard.resolve(project.root);
    const blocked = projects.promotionBlocked(project.id, runId);
    if (blocked !== null) {
      throw new Error(blocked);
    }
    return projects.promote(project.id, runId, overwrite === true);
  });

  ipcMain.handle('artifacts:load', (_event, projectId: string, runId: string) => {
    const project = projects.get(projectId);
    guard.resolve(project.root);
    return loadArtifacts(projects, project.id, runId);
  });
  ipcMain.handle('artifacts:read-file', (_event, projectId: string, runId: string, path: string) => {
    const project = projects.get(projectId);
    guard.resolve(project.root);
    return readArtifactFile(projects, project.id, runId, path);
  });
  ipcMain.handle('artifacts:open', async (_event, projectId: string, runId: string) => {
    const project = projects.get(projectId);
    guard.resolve(project.root);
    return shell.openPath(guard.resolve(inside(project.root, workspaceFor(project.root, runId))));
  });

  ipcMain.handle('reference:list', () => {
    const root = settings.get().repoRoot;
    if (root === null) {
      return [];
    }
    return buildReference(root);
  });

  ipcMain.handle('chat:send', (_event, request: ChatSendRequest) => chat.send(request));
  ipcMain.handle('chat:confirm', (_event, request: ChatConfirmRequest) => chat.confirm(request));
  ipcMain.handle('chat:cancel', (_event, request: { conversationId: string }) => chat.cancel(request.conversationId));
  ipcMain.handle('chat:history', (_event, conversationId?: string) => chat.snapshot(conversationId));
  ipcMain.handle('chat:reset', (_event, conversationId?: string) => chat.reset(conversationId));
  ipcMain.handle('chat:sessions', () => chat.sessions());
  ipcMain.handle('chat:open', (_event, conversationId: string) => chat.openSession(conversationId));
  ipcMain.handle('chat:rename', (_event, conversationId: string, title: string) =>
    chat.renameSession(conversationId, title),
  );
  ipcMain.handle('chat:remove', (_event, conversationId: string) => chat.removeSession(conversationId));

  ipcMain.handle('repo:detect', (): DetectedRepo => {
    const env = process.env.HARNESS_STUDIO_REPO?.trim();
    const candidate = env !== undefined && env !== ''
      ? resolve(env)
      : (findRepoRoot(process.cwd()) ?? resolve(process.cwd()));
    try {
      return { path: candidate, snapshot: inspectRepo(candidate), reason: null };
    } catch (error) {
      return {
        path: candidate,
        snapshot: null,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  });
  ipcMain.handle('repo:validate', (_event, path: string) => inspectRepo(path));
  ipcMain.handle('repo:choose', async () => {
    const picked = await dialog.showOpenDialog({
      title: 'Choose the BUILDASAAS repository',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || picked.filePaths[0] === undefined) {
      return null;
    }
    const snapshot = inspectRepo(picked.filePaths[0]);
    guard.allow(snapshot.root);
    settings.update({ repoRoot: snapshot.root });
    return snapshot;
  });
  ipcMain.handle('repo:open', (_event, path: string) => {
    const snapshot = inspectRepo(path);
    guard.allow(snapshot.root);
    settings.update({ repoRoot: snapshot.root });
  });

  ipcMain.handle('harness:load', (_event, dir: string) => snapshotOf(guard.resolve(dir)));
  ipcMain.handle('harness:compose', (_event, request: HarnessComposeRequest) => {
    const baseDir = guard.resolve(request.baseDir);
    const outDir = guard.resolve(request.outDir);
    const inputPath = request.inputPath === undefined ? undefined : guard.resolve(request.inputPath);
    return compose({
      ...request,
      baseDir,
      outDir,
      ...(inputPath === undefined ? {} : { inputPath }),
    });
  });
  ipcMain.handle('harness:starter', (_event, dir: string) => {
    const target = guard.resolve(dir);
    const snapshot = writeStarter(target);
    settings.update({ harnessDir: target });
    return snapshot;
  });

  ipcMain.handle('library:load', (_event, file: string) => libraryView(file));
  ipcMain.handle('library:select', (_event, file: string, task: { id: string; set: string; description: string }) =>
    librarySelection(file, task),
  );
  ipcMain.handle('library:create', (_event, file: string) => {
    const target = guard.resolve(file);
    writeHarnessLibrary(target, EMPTY_LIBRARY);
    settings.update({ libraryFile: target });
    return libraryView(target);
  });

  ipcMain.handle('runs:list', (_event, override?: string) => scanRuns(resultsRootOf(override)));
  ipcMain.handle('runs:detail', (_event, resultsPath: string | null, summaryPath?: string) => {
    if (resultsPath === null && summaryPath === undefined) {
      throw new Error('no result file was selected');
    }
    const results = resultsPath === null ? null : guard.resolve(resultsPath);
    const summary = summaryPath === undefined ? undefined : guard.resolve(summaryPath);
    return loadRun(results, summary);
  });

  ipcMain.handle('cli:run', (_event, request: CliRunRequest) => startCli(request));
  ipcMain.handle('cli:stop', (_event, id: string) => {
    active.get(id)?.child.kill();
  });
  ipcMain.handle('cli:list', () => [...active.values()].map((run) => run.info));

  ipcMain.handle('dialog:directory', async (_event, title?: string) => {
    const picked = await dialog.showOpenDialog({
      ...(title === undefined ? {} : { title }),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || picked.filePaths[0] === undefined) {
      return null;
    }
    guard.allow(picked.filePaths[0]);
    return picked.filePaths[0];
  });
  ipcMain.handle(
    'dialog:file',
    async (_event, title?: string, filters?: { name: string; extensions: string[] }[]) => {
      const picked = await dialog.showOpenDialog({
        ...(title === undefined ? {} : { title }),
        properties: ['openFile'],
        ...(filters === undefined ? {} : { filters }),
      });
      if (picked.canceled || picked.filePaths[0] === undefined) {
        return null;
      }
      guard.allowFile(picked.filePaths[0]);
      return picked.filePaths[0];
    },
  );
  ipcMain.handle('dialog:save', async (_event, title?: string, defaultPath?: string) => {
    const picked = await dialog.showSaveDialog({
      ...(title === undefined ? {} : { title }),
      ...(defaultPath === undefined ? {} : { defaultPath }),
    });
    if (picked.canceled || picked.filePath === undefined) {
      return null;
    }
    guard.allowFile(picked.filePath);
    return picked.filePath;
  });

  ipcMain.handle('shell:openPath', async (_event, path: string) => shell.openPath(guard.resolve(path)));
  ipcMain.handle('shell:open-external', async (_event, url: string) => {
    // Only a plain https page: the source table shows URLs that came from a search, so the scheme is
    // checked here rather than trusting what the renderer sent.
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error('that is not a url');
    }
    if (parsed.protocol !== 'https:') {
      throw new Error('only https pages can be opened from here');
    }
    await shell.openExternal(parsed.toString());
  });
  ipcMain.handle('shell:showItemInFolder', (_event, path: string) => {
    shell.showItemInFolder(guard.resolve(path));
  });
  ipcMain.handle('app:info', (): AppInfo => ({
    name: 'BUILDASAAS',
    version: app.getVersion(),
    electron: process.versions.electron ?? 'unknown',
    chrome: process.versions.chrome ?? 'unknown',
    node: process.versions.node,
    platform: process.platform,
  }));
}

function installMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Open repository…',
          click: () => {
            void dialog
              .showOpenDialog({ properties: ['openDirectory'] })
              .then((picked) => {
                if (!picked.canceled && picked.filePaths[0] !== undefined) {
                  try {
                    const snapshot = inspectRepo(picked.filePaths[0]);
                    guard.allow(snapshot.root);
                    settings.update({ repoRoot: snapshot.root });
                    mainWindow?.reload();
                  } catch (error) {
                    dialog.showErrorBox(
                      'Could not open repository',
                      error instanceof Error ? error.message : String(error),
                    );
                  }
                }
              });
          },
        },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        ...(isDev ? [{ role: 'toggleDevTools' } as MenuItemConstructorOptions] : []),
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function installSecurity(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event, url) => {
      const allowed =
        DEV_URL !== undefined ? url.startsWith(DEV_URL) : url.startsWith(pathToFileURL(rendererFile).href);
      if (!allowed) {
        event.preventDefault();
      }
    });
  });
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const csp = isDev
      ? "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' http://localhost:5174; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' ws://localhost:5174 http://localhost:5174; object-src 'none'; base-uri 'none'"
      : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    });
  });
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    backgroundColor: '#f6f7f9',
    title: 'BUILDASAAS',
    webPreferences: {
      preload: preloadFile,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  if (DEV_URL !== undefined) {
    void mainWindow.loadURL(DEV_URL);
  } else {
    void mainWindow.loadFile(rendererFile);
  }
}

function bootstrap(): void {
  void app
    .whenReady()
    .then(() => {
      settings = new SettingsStore(join(app.getPath('userData'), 'settings.json'));
      const root = settings.get().repoRoot;
      if (root !== null) {
        guard.allow(root);
      }
      const harnessDir = settings.get().harnessDir;
      if (harnessDir !== null) {
        guard.allow(harnessDir);
      }
      const libraryFile = settings.get().libraryFile;
      if (libraryFile !== null) {
        guard.allowFile(libraryFile);
      }
      const resultsDir = settings.get().resultsDir;
      if (resultsDir !== null) {
        guard.allow(resultsDir);
      }
      secrets = new SecretStore(join(app.getPath('userData'), 'secrets.bin'));
      projects = new ProjectStore(join(app.getPath('userData'), 'projects.json'));
      for (const project of projects.list()) {
        guard.allow(project.root);
      }
      const activeProjectId = settings.get().control.activeProjectId;
      if (activeProjectId !== null) {
        const activeProject = projects.list().find((project) => project.id === activeProjectId);
        if (activeProject !== undefined) {
          guard.allow(activeProject.root);
        }
      }
      services = new ServiceManager({
        settings,
        secrets,
        projects,
        send,
        openPath: (path) => shell.openPath(path),
      });
      services.startMonitoring();
      control = new ControlService(settings, secrets, projects);
      chat = new ChatService({
        settings,
        secrets,
        control,
        services,
        projects,
        dir: join(app.getPath('userData'), 'chats'),
        legacyFile: join(app.getPath('userData'), 'chat.json'),
      });
      installSecurity();
      installIpc();
      installMenu();
      createWindow();
      const initial = settings.get();
      if (initial.control.autoStartServices && initial.repoRoot !== null) {
        void services.start().catch(() => undefined);
      }
      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          createWindow();
        }
      });
    })
    .catch((error: unknown) => {
      dialog.showErrorBox(
        'BUILDASAAS could not start',
        error instanceof Error ? error.message : String(error),
      );
      app.quit();
    });
}

/**
 * One instance owns the stack, the settings file and the chat store. A second launch focuses the
 * first window; it never starts a second stack or writes the same files.
 */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow !== null) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
    }
  });
  bootstrap();

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('before-quit', () => {
    for (const run of active.values()) {
      run.child.kill();
    }
    services?.stopMonitoring();
    void services?.stop();
  });
}
