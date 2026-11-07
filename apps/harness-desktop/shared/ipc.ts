import type { HarnessFile, HarnessValidation } from '@buildasaas/benchmark/harness';
import type { HarnessLearningInput, HarnessProbe, ComposeDecision } from '@buildasaas/benchmark/harness-learning';
import type { HarnessLibraryEntry } from '@buildasaas/benchmark/harness-library';
import type { BenchmarkReport } from '@buildasaas/benchmark/reporter';
import type { TaskRunRecord } from '@buildasaas/benchmark/types';
import type {
  Alert,
  Approval,
  CreateRunBody,
  DecisionBody,
  Event,
  GovernancePatterns,
  KillSwitch,
  Run,
  RunStatus,
  SetKillSwitchBody,
} from '@buildasaas/contracts';
import type {
  BuildArtifact,
  ContextManifest,
  PlanArtifact,
  ResearchDiscoveryArtifact,
  ResearchReportArtifact,
  VerificationArtifact,
} from '@buildasaas/runtime';

/** The search providers a research run may use; `none` is an explicit opt-out. */
export type SearchProviderChoice = 'auto' | 'duckduckgo' | 'brave' | 'tavily' | 'none';

export type Theme = 'system' | 'light' | 'dark';

export interface ProviderConfig {
  provider: string;
  baseUrl: string;
  model: string;
  family: string;
  priceIn: number | null;
  priceOut: number | null;
  priceCachedIn: number | null;
}

export interface ModelInfo {
  id: string;
  name: string | null;
  contextWindow: number | null;
  maxOutput: number | null;
}

export interface ModelTestResult {
  ok: boolean;
  model: string;
  ms: number;
  /** A short, scrubbed excerpt of the answer; never the key or the whole completion. */
  reply: string;
  detail: string | null;
}

export interface ControlSettings {
  databaseUrl: string;
  redisUrl: string;
  apiHost: string;
  apiPort: number;
  apiOperator: string;
  apiRoles: string[];
  manageServices: boolean;
  autoStartServices: boolean;
  model: ProviderConfig;
  reviewModel: ProviderConfig;
  costCapUsd: number | null;
  runBudgetUsd: number | null;
  agentImage: string;
  agentChecks: string[][];
  agentAcceptance: string[][] | null;
  agentEgress: string[];
  agentInstall: string[] | null;
  agentInstallEgress: string[];
  agentInstallAllowlist: string[];
  maxRevisions: number;
  maxTokens: number;
  orchestration: 'fixed' | 'adaptive';
  policyAllowedActions: string[];
  researchEnabled: boolean;
  /** Which search provider research uses; `auto` is DuckDuckGo (no key). */
  searchProvider: SearchProviderChoice;
  /** DuckDuckGo result-page reading can be switched off. */
  searchDuckduckgoEnabled: boolean;
  /** Fall back to DuckDuckGo when a keyed provider fails. Recorded in the run's discovery artifact. */
  searchAllowFallback: boolean;
  /** The most sources one research run may fetch (1–25). */
  researchMaxSources: number;
  /** Default recency window (`30d`, `90d`, `1y`); empty means the provider's default. */
  researchTimeframe: string;
  researchIncludeDomains: string[];
  researchExcludeDomains: string[];
  researchMaxQueries: number;
  researchMaxRounds: number;
  researchPerHost: number;
  chatConfirmMutating: boolean;
  activeProjectId: string | null;
}

const DEFAULT_MODEL: ProviderConfig = {
  provider: 'openai',
  baseUrl: '',
  model: '',
  family: '',
  priceIn: null,
  priceOut: null,
  priceCachedIn: null,
};

export const DEFAULT_CONTROL_SETTINGS: ControlSettings = {
  databaseUrl: 'postgres://buildasaas:buildasaas@localhost:5432/buildasaas',
  redisUrl: 'redis://localhost:6379',
  apiHost: '127.0.0.1',
  apiPort: 8787,
  apiOperator: 'operator',
  apiRoles: [],
  manageServices: true,
  autoStartServices: false,
  model: { ...DEFAULT_MODEL },
  reviewModel: { ...DEFAULT_MODEL },
  costCapUsd: null,
  runBudgetUsd: null,
  agentImage: 'node:22-bookworm-slim',
  agentChecks: [['npm', 'test']],
  agentAcceptance: [['npm', 'test']],
  agentEgress: [],
  agentInstall: ['npm', 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--no-bin-links'],
  agentInstallEgress: ['registry.npmjs.org'],
  agentInstallAllowlist: [],
  maxRevisions: 3,
  maxTokens: 32_768,
  orchestration: 'adaptive',
  policyAllowedActions: ['read', 'write', 'generate', 'sandbox_exec', 'web_fetch', 'web_search', 'egress'],
  researchEnabled: true,
  // DuckDuckGo needs no key, so autonomous discovery works on a fresh install.
  searchProvider: 'auto',
  searchDuckduckgoEnabled: true,
  searchAllowFallback: true,
  researchMaxSources: 12,
  researchTimeframe: '',
  researchIncludeDomains: [],
  researchExcludeDomains: [],
  researchMaxQueries: 8,
  researchMaxRounds: 2,
  researchPerHost: 2,
  chatConfirmMutating: true,
  activeProjectId: null,
};

export interface Settings {
  repoRoot: string | null;
  harnessDir: string | null;
  resultsDir: string | null;
  libraryFile: string | null;
  theme: Theme;
  reduceMotion: boolean;
  onboardingDone: boolean;
  control: ControlSettings;
}

export const DEFAULT_SETTINGS: Settings = {
  repoRoot: null,
  harnessDir: null,
  resultsDir: null,
  libraryFile: null,
  theme: 'system',
  reduceMotion: false,
  onboardingDone: false,
  control: { ...DEFAULT_CONTROL_SETTINGS },
};

export interface RepoSnapshot {
  root: string;
  name: string;
  branch: string | null;
  commit: string | null;
  dirty: boolean;
  packageManager: string | null;
  nodeVersion: string;
  hasPackageJson: boolean;
  hasBenchmark: boolean;
  hasApps: boolean;
  benchmarkCli: boolean;
}

export interface DetectedRepo {
  /** A candidate path (the editor's cwd or the one the app was launched with). */
  path: string;
  snapshot: RepoSnapshot | null;
  reason: string | null;
}

export interface ComponentGroup {
  name: string;
  kind: string;
  description: string;
  files: string[];
}

export interface HarnessSnapshot {
  dir: string;
  files: HarnessFile[];
  validation: HarnessValidation;
  groups: ComponentGroup[];
  offSurface: string[];
  loadedAt: string;
}

export interface HarnessComposeRequest {
  baseDir: string;
  inputPath?: string;
  input?: HarnessLearningInput;
  outDir: string;
  /** Parse, validate and compose in memory; write nothing. */
  dryRun?: boolean;
  /** The caller has confirmed replacing the files already in the output directory. */
  overwrite?: boolean;
}

export interface HarnessComposePreview {
  reference: HarnessLearningInput['reference'];
  probes: readonly {
    scope: HarnessProbe['candidate']['scope'];
    notes: string;
    changedPaths: readonly string[];
    verdict: HarnessProbe['contrast']['verdict'];
    evidence: readonly string[];
  }[];
  decisions: readonly ComposeDecision[];
  keptBase: boolean;
}

export interface HarnessComposeResult extends HarnessComposePreview {
  outDir: string;
  written: readonly string[];
  /** Set when the output directory is not empty and `overwrite` was not given. Nothing was written. */
  conflict: { entries: readonly string[] } | null;
}

export interface LibraryView {
  path: string;
  entries: HarnessLibraryEntry[];
  rendered: string;
}

export interface LibrarySelection {
  entry: HarnessLibraryEntry;
  relevance: number;
}

export interface RunIndexEntry {
  id: string;
  relativePath: string;
  resultsPath: string | null;
  summaryPath: string | null;
  generatedAt: string | null;
  executor: string | null;
  split: string | null;
  runCount: number;
  successRate: number | null;
  costUsd: number | null;
  tokens: number | null;
  agentSteps: number | null;
  toolErrors: number | null;
  failures: number;
  error: string | null;
}

export interface RunDetail extends RunIndexEntry {
  report: BenchmarkReport | null;
  records: TaskRunRecord[];
  readAt: string;
}

export type CliCommandId =
  | 'tasks'
  | 'check'
  | 'lint'
  | 'self-test'
  | 'verify-live'
  | 'harness-dir'
  | 'harness-compose'
  | 'harness-library'
  | 'outcomes'
  | 'compare'
  | 'route'
  | 'train'
  | 'benchmark-build'
  | 'verify';

export interface CliRunRequest {
  command: CliCommandId;
  args?: Readonly<Record<string, string>>;
}

export interface CliRunInfo {
  id: string;
  command: CliCommandId;
  label: string;
  startedAt: string;
}

export interface CliEvent {
  id: string;
  stream: 'stdout' | 'stderr';
  text: string;
  at: string;
}

export interface CliExit {
  id: string;
  code: number | null;
  signal: string | null;
  durationMs: number;
  truncated: boolean;
}

export interface AppInfo {
  name: string;
  version: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
}

export type SecretName =
  | 'apiToken'
  | 'modelApiKey'
  | 'reviewModelApiKey'
  | 'anthropicApiKey'
  | 'openaiApiKey'
  | 'googleApiKey'
  /** Optional: only Brave or Tavily need a key. DuckDuckGo needs none. */
  | 'searchApiKey';

export interface SecretsStatus {
  apiToken: boolean;
  modelApiKey: boolean;
  reviewModelApiKey: boolean;
  anthropicApiKey: boolean;
  openaiApiKey: boolean;
  googleApiKey: boolean;
  searchApiKey: boolean;
}

export interface SecretRotation {
  status: SecretsStatus;
  /** True when the API was running and has been restarted with the new token. */
  restarted: boolean;
  detail: string;
}

export type ServicePhase = 'stopped' | 'starting' | 'running' | 'error';
export type DockerPhase = 'unknown' | 'available' | 'missing' | 'error';

export interface ServiceStatus {
  docker: DockerPhase;
  api: ServicePhase;
  worker: ServicePhase;
  apiUrl: string;
  apiHealthy: boolean;
  workerReady: boolean;
  projectId: string | null;
  detail: string | null;
  /** The last actual transition, never the time of the read. */
  updatedAt: string;
  /** When the API (and then the worker) most recently started. */
  startedAt: string | null;
}

export interface ServiceLog {
  source: 'docker' | 'api' | 'worker' | 'app';
  stream: 'stdout' | 'stderr';
  text: string;
  at: string;
}

export interface Project {
  id: string;
  name: string;
  root: string;
  createdAt: string;
  updatedAt: string;
  status: 'active' | 'idle' | 'archived';
  gitInitialized: boolean;
  lastRunId: string | null;
}

export interface ProjectRun {
  runId: string;
  projectId: string;
  mode: 'task' | 'research' | 'product' | 'stages';
  spec: string;
  createdAt: string;
  status: RunStatus | null;
  criticality: Criticality | null;
  promotedAt: string | null;
}

export interface PromotionResult {
  projectId: string;
  runId: string;
  written: string[];
  overwritten: string[];
  conflicts: string[];
  backupDir: string | null;
  commit: string | null;
}

export interface PromotionPreview {
  projectId: string;
  runId: string;
  /** Every path the run workspace would write, relative to the project root. */
  files: string[];
  /** Paths that already exist with different content. */
  conflicts: string[];
  /** Paths that already exist with identical content. */
  unchanged: string[];
  /** Why a promotion is refused, when the run is not succeeded. */
  blocked: string | null;
  backupDir: string | null;
}

export interface Criticality {
  level: 'routine' | 'elevated' | 'critical';
  reasons: string[];
}

export interface WorkspaceFile {
  path: string;
  bytes: number;
}

export interface RunArtifacts {
  runId: string;
  projectId: string;
  runRoot: string;
  artifactsPath: string;
  workspaceDir: string;
  plan: PlanArtifact | null;
  builds: BuildArtifact[];
  verification: VerificationArtifact | null;
  contexts: { stage: string; manifest: ContextManifest }[];
  /** What the agent searched for and which sources it chose, frozen before any fetch. */
  discovery: ResearchDiscoveryArtifact | null;
  /** Per-source fetch outcomes, verified findings and the gate, as the Sources tab reads them. */
  research: ResearchReportArtifact | null;
  files: WorkspaceFile[];
  readAt: string;
}

/** The result of the Settings "Test search" button: one query through the configured provider. */
export interface SearchTestResult {
  ok: boolean;
  /** The provider that answered, or `null` when none did. */
  provider: string | null;
  ms: number;
  resultCount: number;
  /** The first two result titles, scrubbed: enough to prove a search ran, not a transcript. */
  sample: string[];
  detail: string;
}

export type ReferenceKind = 'endpoint' | 'decision' | 'doc' | 'run' | 'gate';

export interface ReferenceEntry {
  id: string;
  kind: ReferenceKind;
  title: string;
  body: string;
  citation: string;
  tags: string[];
}

export interface ControlCreateRunInput {
  projectId: string;
  body: CreateRunBody;
  spec: string;
  mode: ProjectRun['mode'];
}

export type ChatRole = 'user' | 'assistant' | 'tool' | 'system';

export type ChatMessageStatus =
  | 'thinking'
  | 'tool-running'
  | 'waiting-approval'
  | 'done'
  | 'failed';

export interface ChatToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  risk: 'read' | 'mutate';
  status: 'pending' | 'running' | 'done' | 'error' | 'denied';
  result?: unknown;
  error?: string;
  /** The result was too large for a chat row; the full value stayed in main. */
  resultTruncated?: boolean;
  /** Size of the full serialised result, in characters. */
  resultSize?: number;
  durationMs?: number;
}

export interface ChatCitation {
  kind: ReferenceKind;
  ref: string;
  label: string;
}

export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  at: string;
  /** Rendered beside the message; never folded into `content`. */
  status?: ChatMessageStatus;
  toolCalls?: ChatToolCall[];
  citations?: ChatCitation[];
  error?: string | null;
  /** Hidden by default; replayed to the model, shown on request. */
  reasoning?: string | null;
  /** Groups the messages of one user turn. */
  turnId?: string | null;
  /** The project the thread was bound to when the turn ran. */
  projectId?: string | null;
}

export interface ChatPending {
  conversationId: string;
  toolCalls: ChatToolCall[];
}

export type ChatTurnStatus =
  | 'idle'
  | 'thinking'
  | 'tool-running'
  | 'waiting-approval'
  | 'done'
  | 'failed';

export interface ChatTurnResult {
  conversationId: string;
  messages: ChatMessage[];
  pending: ChatPending | null;
  error: string | null;
  /** True while main is running a turn for this conversation. */
  busy?: boolean;
  status?: ChatTurnStatus;
}

export interface ChatSessionSummary {
  id: string;
  title: string;
  projectId: string | null;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  hasPending: boolean;
}

export interface ChatSendRequest {
  conversationId?: string;
  text: string;
  projectId?: string | null;
}

export interface ChatConfirmRequest {
  conversationId: string;
  approved: boolean;
}

export interface ChatCancelRequest {
  conversationId: string;
}

export interface HarnessBridge {
  settings: {
    get(): Promise<Settings>;
    save(patch: Partial<Settings>): Promise<Settings>;
  };
  secrets: {
    status(): Promise<SecretsStatus>;
    set(name: SecretName, value: string): Promise<SecretsStatus>;
    clear(name: SecretName): Promise<SecretsStatus>;
    rotateApiToken(): Promise<SecretRotation>;
  };
  services: {
    status(): Promise<ServiceStatus>;
    start(): Promise<ServiceStatus>;
    stop(): Promise<ServiceStatus>;
    restart(): Promise<ServiceStatus>;
    restartWorker(): Promise<ServiceStatus>;
    stopWorker(): Promise<ServiceStatus>;
    stopContainers(): Promise<ServiceStatus>;
    rebuildBackend(): Promise<ServiceStatus>;
    startDocker(): Promise<ServiceStatus>;
    openDockerDashboard(): Promise<void>;
    openComposeFile(): Promise<void>;
    logs(): Promise<ServiceLog[]>;
    clearLogs(): Promise<void>;
    onLog(listener: (event: ServiceLog) => void): () => void;
    onStatus(listener: (status: ServiceStatus) => void): () => void;
  };
  models: {
    /** GET the provider's /v1/models using the saved key for this slot. */
    list(slot: 'model' | 'reviewModel', baseUrl?: string): Promise<ModelInfo[]>;
    /** One bounded completion, to prove the route before a worker depends on it. */
    test(slot: 'model' | 'reviewModel'): Promise<ModelTestResult>;
  };
  research: {
    /** One search through the provider configured in Settings. No model call, no key needed for DuckDuckGo. */
    testSearch(): Promise<SearchTestResult>;
  };
  control: {
    health(): Promise<boolean>;
    listRuns(filter?: { status?: RunStatus; limit?: number }): Promise<Run[]>;
    getRun(runId: string): Promise<Run>;
    events(runId: string): Promise<Event[]>;
    approvalsForRun(runId: string): Promise<Approval[]>;
    createRun(input: ControlCreateRunInput): Promise<{ runId: string; projectRun: ProjectRun }>;
    pendingApprovals(): Promise<Approval[]>;
    decide(approvalId: string, body: DecisionBody): Promise<Approval>;
    governance(): Promise<GovernancePatterns>;
    killSwitches(): Promise<KillSwitch[]>;
    setKillSwitch(body: SetKillSwitchBody): Promise<KillSwitch>;
    alerts(filter?: { unacked?: boolean }): Promise<Alert[]>;
    ackAlert(seq: number): Promise<void>;
  };
  projects: {
    list(): Promise<Project[]>;
    create(input: { name: string; root: string; initGit: boolean }): Promise<Project>;
    setActive(projectId: string): Promise<Project>;
    open(projectId: string): Promise<string>;
    chooseFolder(): Promise<string | null>;
    runs(projectId: string): Promise<ProjectRun[]>;
    promote(projectId: string, runId: string, overwrite?: boolean): Promise<PromotionResult>;
    /** What a promotion would write and which files would be overwritten. Writes nothing. */
    previewPromotion(projectId: string, runId: string): Promise<PromotionPreview>;
    rename(projectId: string, name: string): Promise<Project>;
    archive(projectId: string): Promise<Project>;
    unregister(projectId: string): Promise<void>;
  };
  artifacts: {
    load(projectId: string, runId: string): Promise<RunArtifacts>;
    readFile(projectId: string, runId: string, path: string): Promise<string>;
    open(projectId: string, runId: string): Promise<string>;
  };
  reference: {
    list(): Promise<ReferenceEntry[]>;
  };
  chat: {
    send(request: ChatSendRequest): Promise<ChatTurnResult>;
    confirm(request: ChatConfirmRequest): Promise<ChatTurnResult>;
    cancel(request: ChatCancelRequest): Promise<ChatTurnResult>;
    history(conversationId?: string): Promise<ChatTurnResult>;
    reset(conversationId?: string): Promise<ChatTurnResult>;
    sessions(): Promise<ChatSessionSummary[]>;
    openSession(conversationId: string): Promise<ChatTurnResult>;
    renameSession(conversationId: string, title: string): Promise<ChatSessionSummary[]>;
    removeSession(conversationId: string): Promise<ChatSessionSummary[]>;
  };
  repo: {
    detect(): Promise<DetectedRepo>;
    validate(path: string): Promise<RepoSnapshot>;
    choose(): Promise<RepoSnapshot | null>;
    open(path: string): Promise<void>;
  };
  harness: {
    load(dir: string): Promise<HarnessSnapshot>;
    compose(request: HarnessComposeRequest): Promise<HarnessComposeResult>;
    starter(dir: string): Promise<HarnessSnapshot>;
  };
  library: {
    load(file: string): Promise<LibraryView>;
    select(file: string, task: { id: string; set: string; description: string }): Promise<LibrarySelection[]>;
    create(file: string): Promise<LibraryView>;
  };
  runs: {
    list(resultsDir?: string): Promise<RunIndexEntry[]>;
    detail(resultsPath: string | null, summaryPath?: string): Promise<RunDetail>;
  };
  cli: {
    run(request: CliRunRequest): Promise<CliRunInfo>;
    stop(id: string): Promise<void>;
    list(): Promise<CliRunInfo[]>;
    onEvent(listener: (event: CliEvent) => void): () => void;
    onExit(listener: (event: CliExit) => void): () => void;
  };
  dialog: {
    directory(title?: string): Promise<string | null>;
    file(title?: string, filters?: { name: string; extensions: string[] }[]): Promise<string | null>;
    save(title?: string, defaultPath?: string): Promise<string | null>;
  };
  shell: {
    openPath(path: string): Promise<string>;
    showItemInFolder(path: string): Promise<void>;
    /** Open an https page in the operator's browser. Any other scheme is refused. */
    openExternal(url: string): Promise<void>;
  };
  app: {
    info(): Promise<AppInfo>;
  };
}
