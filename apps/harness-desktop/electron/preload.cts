import { contextBridge, ipcRenderer } from 'electron';

import type {
  CliEvent,
  CliExit,
  HarnessBridge,
  ServiceLog,
  ServiceStatus,
} from '../shared/ipc.js';

const bridge: HarnessBridge = {
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    save: (patch) => ipcRenderer.invoke('settings:save', patch),
  },
  secrets: {
    status: () => ipcRenderer.invoke('secrets:status'),
    set: (name, value) => ipcRenderer.invoke('secrets:set', name, value),
    clear: (name) => ipcRenderer.invoke('secrets:clear', name),
    rotateApiToken: () => ipcRenderer.invoke('secrets:rotate-api-token'),
  },
  services: {
    status: () => ipcRenderer.invoke('services:status'),
    start: () => ipcRenderer.invoke('services:start'),
    stop: () => ipcRenderer.invoke('services:stop'),
    restart: () => ipcRenderer.invoke('services:restart'),
    restartWorker: () => ipcRenderer.invoke('services:restart-worker'),
    stopWorker: () => ipcRenderer.invoke('services:stop-worker'),
    stopContainers: () => ipcRenderer.invoke('services:stop-containers'),
    rebuildBackend: () => ipcRenderer.invoke('services:rebuild-backend'),
    startDocker: () => ipcRenderer.invoke('services:start-docker'),
    openDockerDashboard: async () => {
      await ipcRenderer.invoke('services:open-docker');
    },
    openComposeFile: async () => {
      await ipcRenderer.invoke('services:open-compose');
    },
    logs: () => ipcRenderer.invoke('services:logs'),
    clearLogs: () => ipcRenderer.invoke('services:clear-logs'),
    onLog: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, entry: ServiceLog): void => listener(entry);
      ipcRenderer.on('services:log', handler);
      return () => {
        ipcRenderer.removeListener('services:log', handler);
      };
    },
    onStatus: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, status: ServiceStatus): void =>
        listener(status);
      ipcRenderer.on('services:status', handler);
      return () => {
        ipcRenderer.removeListener('services:status', handler);
      };
    },
  },
  models: {
    list: (slot, baseUrl) => ipcRenderer.invoke('models:list', slot, baseUrl),
    test: (slot) => ipcRenderer.invoke('models:test', slot),
  },
  research: {
    testSearch: () => ipcRenderer.invoke('research:test-search'),
  },
  control: {
    health: () => ipcRenderer.invoke('control:health'),
    listRuns: (filter) => ipcRenderer.invoke('control:list-runs', filter),
    getRun: (runId) => ipcRenderer.invoke('control:get-run', runId),
    events: (runId) => ipcRenderer.invoke('control:events', runId),
    approvalsForRun: (runId) => ipcRenderer.invoke('control:approvals-for-run', runId),
    createRun: (input) => ipcRenderer.invoke('control:create-run', input),
    pendingApprovals: () => ipcRenderer.invoke('control:pending-approvals'),
    decide: (approvalId, body) => ipcRenderer.invoke('control:decide', approvalId, body),
    governance: () => ipcRenderer.invoke('control:governance'),
    killSwitches: () => ipcRenderer.invoke('control:kill-switches'),
    setKillSwitch: (body) => ipcRenderer.invoke('control:set-kill-switch', body),
    alerts: (filter) => ipcRenderer.invoke('control:alerts', filter),
    ackAlert: (seq) => ipcRenderer.invoke('control:ack-alert', seq),
  },
  projects: {
    list: () => ipcRenderer.invoke('projects:list'),
    create: (input) => ipcRenderer.invoke('projects:create', input),
    setActive: (projectId) => ipcRenderer.invoke('projects:set-active', projectId),
    open: (projectId) => ipcRenderer.invoke('projects:open', projectId),
    chooseFolder: () => ipcRenderer.invoke('projects:choose-folder'),
    runs: (projectId) => ipcRenderer.invoke('projects:runs', projectId),
    promote: (projectId, runId, overwrite) =>
      ipcRenderer.invoke('projects:promote', projectId, runId, overwrite),
    previewPromotion: (projectId, runId) =>
      ipcRenderer.invoke('projects:preview-promotion', projectId, runId),
    rename: (projectId, name) => ipcRenderer.invoke('projects:rename', projectId, name),
    archive: (projectId) => ipcRenderer.invoke('projects:archive', projectId),
    unregister: async (projectId) => {
      await ipcRenderer.invoke('projects:unregister', projectId);
    },
  },
  artifacts: {
    load: (projectId, runId) => ipcRenderer.invoke('artifacts:load', projectId, runId),
    readFile: (projectId, runId, path) =>
      ipcRenderer.invoke('artifacts:read-file', projectId, runId, path),
    open: (projectId, runId) => ipcRenderer.invoke('artifacts:open', projectId, runId),
  },
  reference: {
    list: () => ipcRenderer.invoke('reference:list'),
  },
  chat: {
    send: (request) => ipcRenderer.invoke('chat:send', request),
    confirm: (request) => ipcRenderer.invoke('chat:confirm', request),
    cancel: (request) => ipcRenderer.invoke('chat:cancel', request),
    history: (conversationId) => ipcRenderer.invoke('chat:history', conversationId),
    reset: (conversationId) => ipcRenderer.invoke('chat:reset', conversationId),
    sessions: () => ipcRenderer.invoke('chat:sessions'),
    openSession: (conversationId) => ipcRenderer.invoke('chat:open', conversationId),
    renameSession: (conversationId, title) =>
      ipcRenderer.invoke('chat:rename', conversationId, title),
    removeSession: (conversationId) => ipcRenderer.invoke('chat:remove', conversationId),
  },
  repo: {
    detect: () => ipcRenderer.invoke('repo:detect'),
    validate: (path) => ipcRenderer.invoke('repo:validate', path),
    choose: () => ipcRenderer.invoke('repo:choose'),
    open: async (path) => {
      await ipcRenderer.invoke('repo:open', path);
    },
  },
  harness: {
    load: (dir) => ipcRenderer.invoke('harness:load', dir),
    compose: (request) => ipcRenderer.invoke('harness:compose', request),
    starter: (dir) => ipcRenderer.invoke('harness:starter', dir),
  },
  library: {
    load: (file) => ipcRenderer.invoke('library:load', file),
    select: (file, task) => ipcRenderer.invoke('library:select', file, task),
    create: (file) => ipcRenderer.invoke('library:create', file),
  },
  runs: {
    list: (resultsDir) => ipcRenderer.invoke('runs:list', resultsDir),
    detail: (resultsPath, summaryPath) =>
      ipcRenderer.invoke('runs:detail', resultsPath, summaryPath),
  },
  cli: {
    run: (request) => ipcRenderer.invoke('cli:run', request),
    stop: (id) => ipcRenderer.invoke('cli:stop', id),
    list: () => ipcRenderer.invoke('cli:list'),
    onEvent: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, event: CliEvent): void => listener(event);
      ipcRenderer.on('cli:event', handler);
      return () => {
        ipcRenderer.removeListener('cli:event', handler);
      };
    },
    onExit: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, event: CliExit): void => listener(event);
      ipcRenderer.on('cli:exit', handler);
      return () => {
        ipcRenderer.removeListener('cli:exit', handler);
      };
    },
  },
  dialog: {
    directory: (title) => ipcRenderer.invoke('dialog:directory', title),
    file: (title, filters) => ipcRenderer.invoke('dialog:file', title, filters),
    save: (title, defaultPath) => ipcRenderer.invoke('dialog:save', title, defaultPath),
  },
  shell: {
    openPath: (path) => ipcRenderer.invoke('shell:openPath', path),
    showItemInFolder: async (path) => {
      await ipcRenderer.invoke('shell:showItemInFolder', path);
    },
    openExternal: async (url) => {
      await ipcRenderer.invoke('shell:open-external', url);
    },
  },
  app: {
    info: () => ipcRenderer.invoke('app:info'),
  },
};

contextBridge.exposeInMainWorld('harness', bridge);
