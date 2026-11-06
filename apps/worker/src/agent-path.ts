import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { MemoryGovernor, PostgresKnowledgeStore } from '@buildasaas/memory';
import type { createPool } from '@buildasaas/memory';
import {
  AnthropicAdapter,
  DEFAULT_PRICING,
  DefaultModelGateway,
  OpenAiAdapter,
  ProviderCostCaps,
  defaultTransport,
  guardedTransport,
  routeKey,
} from '@buildasaas/model-gateway';
import type {
  ModelGateway,
  ProviderAdapter,
  ProviderCostBudget,
  ProviderId,
  ReservationStore,
  RouteKey,
  Transport,
  UnknownUsageSink,
} from '@buildasaas/model-gateway';
import { assertUnlinkedInsideRoot, isEgressAllowed } from '@buildasaas/sandbox';
import type { DockerRunnerConfig, SandboxRunner } from '@buildasaas/sandbox';
import { AGENT_PATH_INTERNAL_ACTIONS, AGENT_PATH_STAGE_SPECS, FileWorkspace, MAX_WORK_STEPS, StageOutcome, buildAgentPath, checkFailureReason } from '@buildasaas/runtime';
import type {
  AcceptancePort,
  AgentPathCheck,
  AgentPathInstall,
  AgentPathQa,
  ContextMode,
  DeclinedPart,
  EditFormat,
  ReasoningEffort,
  ApprovalHandoff,
  Authorizer,
  CheckResult,
  EventSink,
  PathModel,
  PathModelSlot,
  StageBinding,
  StageContext,
  StageHandler,
} from '@buildasaas/runtime';
import type { ModelTier } from '@buildasaas/shared-types';

import { WorkspaceOwnedRunner } from './sandbox-owner.js';

/**
 * Wiring the agent path into the worker's stage-handler registry.
 *
 * `buildAgentPath` (in `@buildasaas/runtime`) is deliberately bound to **one run** — its deps carry
 * the `runId` and the specification. A worker serves many runs, so this module composes a path *per
 * run*: each of the four stages resolves `context.runId` and builds (once) the path for that run,
 * which is also what keeps a run's plan, baseline and evidence together. The model, the runner, the
 * policy and memory are shared across runs; the workspace and the acceptance leg are not (each run
 * gets its own directory under `AGENT_PATH_ROOT`, and its own acceptance leg built on that directory,
 * so two runs cannot write over each other or be scored against each other's tree).
 *
 * The four stages are registered in the same registry the worker loads through `WORKER_HANDLERS`, so
 * a run whose stages are `plan`/`code`/`test`/`review` is executed by a running worker. Nothing is
 * registered unless the agent path is configured (`AGENT_PATH_ROOT`), which is why an unconfigured
 * worker behaves exactly as before.
 */

export const AGENT_PATH_STAGES = ['plan', 'code', 'test', 'review'] as const;

export interface AgentPathWorkerConfig {
  /** The guard root; each run's workspace and snapshot live under `<root>/runs/<runId>/`. */
  root: string;
  /** The image every check runs in. */
  image: string;
  /** Build, typecheck, lint, … — each runs in the sandbox and must exit zero. */
  checks: readonly AgentPathCheck[];
  /** The generated product's acceptance suite. Empty means the leg reports a skip, never a pass. */
  acceptance: readonly AgentPathCheck[];
  egressAllowlist: readonly string[];
  /** How the candidate's declared dependencies are installed (`AGENT_PATH_INSTALL`); absent = never. */
  install?: AgentPathInstall;
  /** The sandbox's egress proxy (`SANDBOX_EGRESS_*`); required by anything granted network access. */
  egress?: SandboxEgressConfig;
  maxRevisions: number;
  /** The `max_tokens` of every completion; defaults to {@link DEFAULT_AGENT_PATH_MAX_TOKENS}. */
  maxTokens?: number;
  coderFamily: string;
  reviewerFamily: string;
  /**
   * C's stages, as the benchmark measures them. `loadAgentPathWorkerConfig` sets each to C's default; a
   * configuration built without them runs the path as before they existed (whole files, one reply, the
   * provider's reasoning effort, the fixed view, no QA).
   */
  /** The QA specialist's tests: written before the coder starts, run after each candidate. */
  qa?: AgentPathQa;
  editFormat?: EditFormat;
  /** The decomposed implementation's step bound; 0 or absent is one reply. */
  maxSteps?: number;
  /** The planner's and the coder's reasoning effort; absent is the provider's default. */
  reasoningEffort?: ReasoningEffort;
  contextMode?: ContextMode;
}

/** The QA specialist's instruction when `AGENT_PATH_QA_GUIDANCE` gives none. */
export const DEFAULT_QA_GUIDANCE =
  "Write the tests in the repository's own test framework and language, importing the code under test by " +
  'its relative path. Use only what the repository already declares.';

/** One of `allowed` from the environment, `fallback` when unset; anything else is refused at boot. */
function readChoice<T extends string>(
  env: NodeJS.ProcessEnv,
  name: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const raw = (env[name] ?? '').trim();
  if (raw === '') {
    return fallback;
  }
  if (!(allowed as readonly string[]).includes(raw)) {
    throw new Error(`${name} must be one of ${allowed.join(', ')} (got '${raw}')`);
  }
  return raw as T;
}

/**
 * The QA specialist from the environment: the command that runs its tests and the path they are written
 * to, both or neither. A path with no command is a QA file nothing runs; a command with no path runs tests
 * the specialist did not write.
 */
function readQa(env: NodeJS.ProcessEnv): AgentPathQa | undefined {
  const command = parseCommand(env.AGENT_PATH_QA_COMMAND, 'AGENT_PATH_QA_COMMAND');
  const path = (env.AGENT_PATH_QA_PATH ?? '').trim();
  if (command === undefined && path === '') {
    return undefined;
  }
  if (command === undefined || path === '') {
    throw new Error('AGENT_PATH_QA_COMMAND and AGENT_PATH_QA_PATH are set together or not at all');
  }
  return {
    path,
    command,
    guidance: (env.AGENT_PATH_QA_GUIDANCE ?? '').trim() || DEFAULT_QA_GUIDANCE,
    // Measured in the benchmark (L24): at its default effort the QA model reasoned past its timeout.
    reasoningEffort: 'low',
  };
}

export interface AgentPathPorts {
  coder: PathModelSlot;
  reviewer: PathModelSlot;
  policy: Authorizer;
  runner: SandboxRunner;
  /**
   * The generated product's acceptance leg, built **per run from that run's own workspace**. A single
   * instance shared across runs is the defect this port exists to prevent: it carried no workspace, so
   * every case ran against the image's own directory and its verdict was a statement about the image
   * (the same shape as the during-run check mount, `2c9be5d`). The workspace is a required argument,
   * so a leg that scores nothing — or another run's tree — cannot be expressed.
   */
  acceptance: (workspaceDir: string) => AcceptancePort;
  /** When present, rejected revisions are recorded as negative knowledge (Rule 8). */
  memory?: MemoryGovernor;
  /** When present, an exhausted revision loop asks an operator through the durable inbox. */
  approvals?: ApprovalHandoff;
  /**
   * When present, every model call a run makes is appended here as a `model.usage` event — the run's
   * own, durable cost record. The worker's gateway ledger is process-wide and in memory, so without
   * this a run's spend is visible nowhere after the process exits. The rules guard's declines are
   * appended to the same log, as one `governance.declined` event.
   */
  usage?: EventSink;
  /**
   * Consulted before each revision of a run's bounded code loop — wired from the executor's own view of
   * the run record, so an operator's cancellation stops the agent path at a boundary it already has.
   * `true` means a cancellation was requested; the revision loop then stops without a further model call
   * or workspace write. Absent, the loop never stops early.
   */
  beforeRevision?: (runId: string) => Promise<boolean>;
}

/**
 * The event type of the parts of a run's brief the rules guard declined: appended once, when the guard
 * has declined anything, so an operator sees what the run was asked and did not do, and the rule why.
 */
export const GOVERNANCE_DECLINED_EVENT = 'governance.declined';

export interface GovernanceDeclinedPayload {
  runId: string;
  /** Each declined part: the brief's sentence and the rule it conflicts with, both quoted verbatim. */
  parts: readonly DeclinedPart[];
}

/** The event type of one model call's usage, appended to the run's event log. */
export const MODEL_USAGE_EVENT = 'model.usage';

export interface ModelUsagePayload {
  runId: string;
  stage: string;
  /** The model slot that answered: the coder's route or the reviewer's. */
  role: 'coder' | 'reviewer';
  /**
   * The specialist that made the call — planner, coder, qa or reviewer — read from the prompt version, so
   * the record is also the run's log of which specialists were invoked. `null` for a prompt with no
   * agent-path version.
   */
  specialist: string | null;
  promptVersion: string | null;
  provider: string;
  model: string;
  /** `null` when the model port reported no usage: unknown, never zero. */
  tokensIn: number | null;
  tokensOut: number | null;
  cachedTokensIn: number | null;
  reasoningTokens: number | null;
  costUsd: number | null;
  latencyMs: number | null;
  cached: boolean;
}

const SPECIALIST_OF: Readonly<Record<string, string>> = {
  plan: 'planner',
  breakdown: 'planner',
  code: 'coder',
  'code-edits': 'coder',
  qa: 'qa',
  review: 'reviewer',
  rules: 'governance',
  context: 'context',
};

/** `agent-path/qa@2` → `qa`, `agent-path/code-edits@2` → `coder`; anything else → `null`. */
export function specialistOf(promptVersion: string | undefined): string | null {
  const stage = /^agent-path\/([\w-]+)@/.exec(promptVersion ?? '')?.[1];
  return stage === undefined ? null : (SPECIALIST_OF[stage] ?? stage);
}

/**
 * A path model that appends each completed call's usage to `sink`. Recording is observability: an
 * append that fails is reported on stderr and never fails the call it describes. A call that fails before
 * the provider answered has no usage to record here; the gateway's own ledger keeps those attempts,
 * and the run and stage it names here are what a durable unknown-usage record is attributed to
 * (`CompletionRequest.runId`/`stage`, FA-024).
 */
export function usageRecordingModel(
  model: PathModel,
  input: { sink: EventSink; runId: string; role: 'coder' | 'reviewer'; stage: () => string },
): PathModel {
  return {
    // The budget the path asks about is the wrapped model's: recording usage must not hide it.
    ...(model.headroom === undefined ? {} : { headroom: (request) => model.headroom?.(request) }),
    complete: async (request) => {
      const result = await model.complete({
        ...request,
        runId: input.runId,
        stage: input.stage(),
      });
      const payload: ModelUsagePayload = {
        runId: input.runId,
        stage: input.stage(),
        role: input.role,
        specialist: specialistOf(request.promptVersion),
        promptVersion: request.promptVersion ?? null,
        provider: result.provider,
        model: result.model,
        tokensIn: result.tokensIn ?? null,
        tokensOut: result.tokensOut ?? null,
        cachedTokensIn: result.cachedTokensIn ?? null,
        reasoningTokens: result.reasoningTokens ?? null,
        costUsd: result.costUsd ?? null,
        latencyMs: result.latencyMs ?? null,
        cached: result.cached,
      };
      try {
        await input.sink.append({
          actor: `agent-path:${input.runId}`,
          type: MODEL_USAGE_EVENT,
          payload,
        });
      } catch (error) {
        console.error(
          `agent path: could not record model usage for run ${input.runId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return result;
    },
  };
}

export const DEFAULT_AGENT_PATH_MAX_REVISIONS = 3;

/**
 * The `max_tokens` every agent-path completion gets unless `AGENT_PATH_MAX_TOKENS` says otherwise.
 * A reasoning model charges its reasoning against the same ceiling as its answer, and the gateway's
 * own default (1024) is spent on reasoning alone — the reply comes back empty with `finish_reason:
 * length`. The same figure as the benchmark's live default.
 */
export const DEFAULT_AGENT_PATH_MAX_TOKENS = 32_768;

function readInt(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number): number {
  const raw = (env[name] ?? '').trim();
  if (raw === '') {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`${name} must be an integer >= ${min} (got '${raw}')`);
  }
  return value;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = (env[name] ?? '').trim();
  if (value === '') {
    throw new Error(`${name} is required when the agent path is configured`);
  }
  return value;
}

/**
 * The egress proxy a sandbox reaches the network through (the `egress-proxy` service in
 * `docker-compose.yml`): the internal network it fronts, its URL from inside that network, and the
 * hosts it grants — which must match the proxy's own `EGRESS_ALLOWLIST`.
 */
export interface SandboxEgressConfig {
  network: string;
  proxyUrl: string;
  hosts: readonly string[];
}

/** The environment every install gets: a home and a package cache on the only writable path, `/tmp`. */
export const INSTALL_ENV: Readonly<Record<string, string>> = {
  HOME: '/tmp',
  npm_config_cache: '/tmp/.npm',
  npm_config_update_notifier: 'false',
};

/** A package manager's cache does not fit the sandbox's default 64 MB `/tmp`. */
export const INSTALL_TMP_MB = 256;

/** The runner settings that send a granted request through the egress proxy. */
export function egressRunnerConfig(egress: SandboxEgressConfig | undefined): DockerRunnerConfig {
  return egress === undefined
    ? {}
    : { egressNetwork: egress.network, egressProxyUrl: egress.proxyUrl, egressHosts: egress.hosts };
}

/** Splits a comma-separated env value into trimmed, non-empty entries. Shared by every loader here. */
/** An npm package name, scoped or not (lower case, no spaces, no leading dot or underscore). */
const NPM_PACKAGE_NAME = /^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;

export function readList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * Parses a JSON array of `{ name, command: string[] }`. A check that does not parse is refused at
 * boot rather than silently dropped: a check nobody can see is a check nobody can trust.
 */
function parseChecks(raw: string | undefined, name: string): AgentPathCheck[] {
  const text = (raw ?? '').trim();
  if (text === '') {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${name} must be a JSON array of {"name","command"} (got '${text}')`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`${name} must be a JSON array of {"name","command"}`);
  }
  return parsed.map((entry) => {
    // Each entry is cast below, so it must be an object first: a `null` entry would be dereferenced
    // rather than refused, which is a crash at boot in place of a message.
    if (typeof entry !== 'object' || entry === null) {
      throw new Error(`${name}: every check must be an object of {"name","command"}`);
    }
    const check = entry as { name?: unknown; command?: unknown };
    if (typeof check.name !== 'string' || check.name.trim() === '') {
      throw new Error(`${name}: every check needs a name`);
    }
    if (
      !Array.isArray(check.command) ||
      check.command.length === 0 ||
      !check.command.every((part) => typeof part === 'string')
    ) {
      throw new Error(`${name}: check '${check.name}' needs a non-empty command array of strings`);
    }
    return { name: check.name, command: check.command };
  });
}

/** A JSON array of strings (one command), or `undefined` when unset. Refused, not guessed, otherwise. */
function parseCommand(raw: string | undefined, name: string): string[] | undefined {
  const text = (raw ?? '').trim();
  if (text === '') {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(
      `${name} must be a JSON array of strings, e.g. ["npm","install"] (got '${text}')`,
    );
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length === 0 ||
    !parsed.every((part) => typeof part === 'string')
  ) {
    throw new Error(`${name} must be a non-empty JSON array of strings`);
  }
  return parsed;
}

/**
 * `SANDBOX_EGRESS_NETWORK`, `SANDBOX_EGRESS_PROXY` and `SANDBOX_EGRESS_HOSTS` as a group: all three or
 * none. A half-configured proxy is refused at boot rather than discovered by the first install.
 */
export function loadSandboxEgress(env: NodeJS.ProcessEnv): SandboxEgressConfig | undefined {
  const network = (env.SANDBOX_EGRESS_NETWORK ?? '').trim();
  const proxyUrl = (env.SANDBOX_EGRESS_PROXY ?? '').trim();
  const hosts = readList(env.SANDBOX_EGRESS_HOSTS);
  if (network === '' && proxyUrl === '' && hosts.length === 0) {
    return undefined;
  }
  if (network === '' || proxyUrl === '' || hosts.length === 0) {
    throw new Error(
      'SANDBOX_EGRESS_NETWORK, SANDBOX_EGRESS_PROXY and SANDBOX_EGRESS_HOSTS must be configured together',
    );
  }
  return { network, proxyUrl, hosts };
}

/** Every host a granted step asks for must be one the proxy grants — checked at boot, not mid-run. */
function assertGranted(
  hosts: readonly string[],
  egress: SandboxEgressConfig | undefined,
  name: string,
): void {
  if (hosts.length === 0) {
    return;
  }
  if (egress === undefined) {
    throw new Error(
      `${name} needs network access, so SANDBOX_EGRESS_NETWORK/PROXY/HOSTS must be configured`,
    );
  }
  const refused = hosts.filter((host) => !isEgressAllowed(host, egress.hosts));
  if (refused.length > 0) {
    throw new Error(`${name} names host(s) the egress proxy does not grant: ${refused.join(', ')}`);
  }
}

/**
 * The agent path's boot configuration, or `undefined` when it is not configured. Mirrors
 * `loadDeploymentConfigIfConfigured`: an unset `AGENT_PATH_ROOT` means the worker registers no
 * agent-path stage, so a stage with no handler still fails loudly rather than being skipped.
 */
export function loadAgentPathWorkerConfig(
  env: NodeJS.ProcessEnv = process.env,
): AgentPathWorkerConfig | undefined {
  const root = (env.AGENT_PATH_ROOT ?? '').trim();
  if (root === '') {
    return undefined;
  }
  const image = required(env, 'AGENT_PATH_IMAGE');
  const checks = parseChecks(env.AGENT_PATH_CHECKS, 'AGENT_PATH_CHECKS');
  if (checks.length === 0) {
    throw new Error(
      'AGENT_PATH_CHECKS must name at least one check: a path whose only checks are skipped can never pass',
    );
  }
  const egress = loadSandboxEgress(env);
  const egressAllowlist = readList(env.AGENT_PATH_EGRESS);
  assertGranted(egressAllowlist, egress, 'AGENT_PATH_EGRESS');
  const installCommand = parseCommand(env.AGENT_PATH_INSTALL, 'AGENT_PATH_INSTALL');
  const installEgress = readList(env.AGENT_PATH_INSTALL_EGRESS);
  if (installCommand === undefined && installEgress.length > 0) {
    throw new Error('AGENT_PATH_INSTALL_EGRESS is set but AGENT_PATH_INSTALL (the command) is not');
  }
  assertGranted(installEgress, egress, 'AGENT_PATH_INSTALL_EGRESS');
  // The packages a candidate may add; unset means any registry package. A name that is not an npm
  // package name is a typo in the operator's list, refused at boot rather than never matching.
  const qa = readQa(env);
  // `provider` leaves the effort to the provider's default.
  const effort = readChoice(
    env,
    'AGENT_PATH_REASONING_EFFORT',
    ['low', 'medium', 'high', 'provider'],
    'medium',
  );
  const installAllowlist = readList(env.AGENT_PATH_INSTALL_ALLOWLIST);
  if (installCommand === undefined && installAllowlist.length > 0) {
    throw new Error(
      'AGENT_PATH_INSTALL_ALLOWLIST is set but AGENT_PATH_INSTALL (the command) is not',
    );
  }
  const badNames = installAllowlist.filter((name) => !NPM_PACKAGE_NAME.test(name));
  if (badNames.length > 0) {
    throw new Error(
      `AGENT_PATH_INSTALL_ALLOWLIST names what is not a package: ${badNames.join(', ')}`,
    );
  }
  return {
    root: resolve(root),
    image,
    checks,
    acceptance: parseChecks(env.AGENT_PATH_ACCEPTANCE, 'AGENT_PATH_ACCEPTANCE'),
    egressAllowlist,
    ...(installCommand === undefined
      ? {}
      : {
          install: {
            command: installCommand,
            egressAllowlist: installEgress,
            env: INSTALL_ENV,
            tmpMb: INSTALL_TMP_MB,
            ...(installAllowlist.length === 0 ? {} : { allowedPackages: installAllowlist }),
          },
        }),
    ...(egress === undefined ? {} : { egress }),
    maxRevisions: readInt(env, 'AGENT_PATH_MAX_REVISIONS', DEFAULT_AGENT_PATH_MAX_REVISIONS, 1),
    maxTokens: readInt(env, 'AGENT_PATH_MAX_TOKENS', DEFAULT_AGENT_PATH_MAX_TOKENS, 1),
    // Declared configuration, never inferred from the provider, the base URL or the model name.
    coderFamily: required(env, 'AGENT_PATH_CODER_FAMILY'),
    reviewerFamily: required(env, 'AGENT_PATH_REVIEWER_FAMILY'),
    // C's stages, each at C's default unless the environment says otherwise.
    ...(qa === undefined ? {} : { qa }),
    editFormat: readChoice(env, 'AGENT_PATH_EDIT_FORMAT', ['search-replace', 'whole'], 'search-replace'),
    maxSteps: readInt(env, 'AGENT_PATH_MAX_STEPS', MAX_WORK_STEPS, 0),
    ...(effort === 'provider' ? {} : { reasoningEffort: effort }),
    contextMode: readChoice(env, 'AGENT_PATH_CONTEXT', ['fixed', 'full', 'selected'], 'fixed'),
  };
}

/** How much of the readable (sanitized) run id is kept ahead of its digest. */
const RUN_SEGMENT_PREFIX_MAX = 96;
/** How many runs' paths are held before the oldest is evicted (see `createAgentPathHandlers`). */
export const MAX_TRACKED_AGENT_PATH_RUNS = 256;

/**
 * The filesystem segment for a run id: safe to interpolate into a path, and **injective**.
 *
 * Sanitizing alone is not injective — `run/1` and `run_1` both collapse to `run_1` — so two distinct
 * runs would be given the same directory and share one workspace. A short digest of the **raw** id is
 * appended, so distinct ids map to distinct segments while the readable prefix is preserved.
 */
export function runWorkspaceSegment(runId: string): string {
  const safe = runId.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+$/, '');
  const prefix = safe === '' ? 'run' : safe.slice(0, RUN_SEGMENT_PREFIX_MAX);
  const digest = createHash('sha256').update(runId).digest('hex').slice(0, 16);
  return `${prefix}-${digest}`;
}

/**
 * The four stage handlers, each composing the per-run path on first use. Because all four close over
 * the same map, a run's stages share one session — which is how `code` sees the plan `plan` produced.
 */
export function createAgentPathHandlers(
  config: AgentPathWorkerConfig,
  ports: AgentPathPorts,
): Record<(typeof AGENT_PATH_STAGES)[number], StageHandler> {
  const paths = new Map<string, ReturnType<typeof buildAgentPath>>();
  const pathProjects = new Map<string, string | undefined>();
  const pathSpecs = new Map<string, string>();
  const completedStages = new Map<string, Set<string>>();
  // Session state and its cancellation signal are shared by a run's stage handlers.
  // Keep this separate from the evictable path cache while a handler is still in flight.
  const activeRuns = new Set<string>();
  // The stage each run is in, so a recorded model call says which stage spent it.
  const stages = new Map<string, string>();
  // The runs whose declines are on their log, so a later stage does not append them again.
  const declinesRecorded = new Set<string>();
  // Bound once per handler set: the revision hook is per run, so it is closed over the run id below.
  const beforeRevision = ports.beforeRevision;
  const slotFor = (
    slot: PathModelSlot,
    runId: string,
    role: 'coder' | 'reviewer',
  ): PathModelSlot =>
    ports.usage === undefined
      ? slot
      : {
          ...slot,
          model: usageRecordingModel(slot.model, {
            sink: ports.usage,
            runId,
            role,
            stage: () => stages.get(runId) ?? 'unknown',
          }),
        };

  const pathFor = (context: StageContext): ReturnType<typeof buildAgentPath> => {
    const { runId, params } = context;
    const spec = typeof params.spec === 'string' ? params.spec : '';
    if (spec.trim() === '') {
      throw new StageOutcome('failed', `agent path: stage params for run '${runId}' must carry a non-empty 'spec'`);
    }
    const runProduct = context.productId?.trim() || undefined;
    const stageProject = typeof params.projectId === 'string' ? params.projectId.trim() || undefined : undefined;
    if (runProduct !== undefined && stageProject !== undefined && runProduct !== stageProject) {
      throw new StageOutcome('failed', 'agent path: stage project does not match the run product');
    }
    const projectId = runProduct ?? stageProject;
    const existing = paths.get(runId);
    if (existing !== undefined) {
      if (pathSpecs.get(runId) !== spec) {
        throw new StageOutcome('failed', 'agent path: stage specification differs from the established run specification');
      }
      if (projectId !== undefined && projectId !== pathProjects.get(runId)) {
        throw new StageOutcome('failed', 'agent path: stage project differs from the established run scope');
      }
      return existing;
    }
    // Injective (see `runWorkspaceSegment`), so two distinct runs never share a workspace.
    const runRoot = join(config.root, 'runs', runWorkspaceSegment(runId));
    const workspaceDir = join(runRoot, 'workspace');
    // The path snapshots the workspace before its first write, and a snapshot of a directory that
    // does not exist is an error rather than an empty baseline — so the directory is created here.
    assertUnlinkedInsideRoot(workspaceDir, config.root, 'workspace');
    mkdirSync(workspaceDir, { recursive: true });
    assertUnlinkedInsideRoot(workspaceDir, config.root, 'workspace');
    const built = buildAgentPath({
      coder: slotFor(ports.coder, runId, 'coder'),
      reviewer: slotFor(ports.reviewer, runId, 'reviewer'),
      policy: ports.policy,
      workspace: new FileWorkspace(workspaceDir, join(runRoot, 'snapshot'), { root: config.root }),
      runner: ports.runner,
      acceptance: ports.acceptance(workspaceDir),
      config: {
        image: config.image,
        checks: config.checks,
        // The tester's checks must run in this run's own tree, not in the image's directory.
        workspacePath: workspaceDir,
        ...(config.egressAllowlist.length === 0 ? {} : { egressAllowlist: config.egressAllowlist }),
        ...(config.install === undefined ? {} : { install: config.install }),
        maxRevisions: config.maxRevisions,
        ...(config.qa === undefined ? {} : { qa: config.qa }),
        ...(config.editFormat === undefined ? {} : { editFormat: config.editFormat }),
        ...(config.maxSteps === undefined || config.maxSteps === 0
          ? {}
          : { decompose: { maxSteps: config.maxSteps } }),
        ...(config.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: { plan: config.reasoningEffort, code: config.reasoningEffort } }),
        ...(config.contextMode === undefined ? {} : { context: { mode: config.contextMode } }),
      },
      runId,
      actor: `agent-path:${runId}`,
      spec,
      ...(projectId === undefined ? {} : { projectId }),
      ...(ports.memory === undefined ? {} : { memory: ports.memory }),
      ...(ports.approvals === undefined ? {} : { approvals: ports.approvals }),
      ...(beforeRevision === undefined ? {} : { beforeRevision: () => beforeRevision(runId) }),
    });
    // A worker serves an unbounded number of runs, so the per-run cache is bounded rather than
    // growing for the life of the process. The oldest entry is evicted once the cap is reached; a run
    // whose entry is evicted mid-flight must be rejected on a later stage if it needs that session.
    if (paths.size >= MAX_TRACKED_AGENT_PATH_RUNS) {
      const oldest = paths.keys().next().value;
      if (oldest !== undefined) {
        paths.delete(oldest);
        pathProjects.delete(oldest);
        pathSpecs.delete(oldest);
        completedStages.delete(oldest);
        stages.delete(oldest);
        declinesRecorded.delete(oldest);
      }
    }
    paths.set(runId, built);
    pathProjects.set(runId, projectId);
    pathSpecs.set(runId, spec);
    return built;
  };

  /**
   * Appends the run's declines once the guard has declined anything. Like the usage record, this is
   * observability: an append that fails is reported on stderr and never fails the stage.
   */
  const recordDeclines = async (runId: string): Promise<void> => {
    const parts = paths.get(runId)?.declined() ?? [];
    if (ports.usage === undefined || parts.length === 0 || declinesRecorded.has(runId)) {
      return;
    }
    declinesRecorded.add(runId);
    const payload: GovernanceDeclinedPayload = { runId, parts };
    try {
      await ports.usage.append({
        actor: `agent-path:${runId}`,
        type: GOVERNANCE_DECLINED_EVENT,
        payload,
      });
    } catch (error) {
      console.error(
        `agent path: could not record the declines of run ${runId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  /** Runs one stage with the run's current stage recorded, so its model calls are attributed to it. */
  const inStage = async (
    context: StageContext,
    handler: () => StageHandler,
  ): Promise<{ detail: string }> => {
    if (activeRuns.has(context.runId)) {
      throw new StageOutcome('unresolved', 'agent path: another stage for this run is still in flight');
    }
    activeRuns.add(context.runId);
    stages.set(context.runId, context.stageKey);
    try {
      const completed = completedStages.get(context.runId);
      const sessionAvailable = paths.has(context.runId);
      const missing = context.replayedStageKeys?.find((key) =>
        AGENT_PATH_STAGES.some((stage) => stage === key) && (!sessionAvailable || completed?.has(key) !== true));
      if (missing !== undefined) {
        throw new StageOutcome('unresolved', `agent path: replayed stage '${missing}' has no available session state`);
      }
      const missingPrior = context.completedStageKeys?.find((key) =>
        AGENT_PATH_STAGES.some((stage) => stage === key) && (!sessionAvailable || completed?.has(key) !== true));
      if (missingPrior !== undefined) {
        throw new StageOutcome('unresolved', `agent path: prior stage '${missingPrior}' has no available session state`);
      }
      const result = await handler().run(context);
      if (context.signal?.aborted === true) {
        throw new StageOutcome('unresolved', 'agent path: stage was aborted before completion could be recorded');
      }
      const recorded = completedStages.get(context.runId) ?? new Set<string>();
      recorded.add(context.stageKey);
      completedStages.set(context.runId, recorded);
      return result;
    } finally {
      // The guard runs before planning, so its declines are known once the first stage settles.
      try {
        await recordDeclines(context.runId);
      } finally {
        activeRuns.delete(context.runId);
      }
    }
  };

  const authorizationFor = (key: (typeof AGENT_PATH_STAGES)[number]): StageBinding => {
    const spec = AGENT_PATH_STAGE_SPECS.find((entry) => entry.key === key);
    if (spec === undefined) throw new Error(`missing canonical authorization for agent stage '${key}'`);
    return { action: spec.action, resource: spec.resource };
  };

  // Each `run` is async so a synchronous failure inside `pathFor` (a missing spec, a bad run id)
  // becomes a rejected promise, which is what every caller's `.catch` expects.
  //
  // `internalActions` is forwarded from the path's own declaration, for the same reason the binding is
  // derived from `AGENT_PATH_STAGE_SPECS` rather than copied: without it the worker's registration would
  // declare nothing, so the executor's one stage approval would name nothing and its boundary would probe
  // nothing — and under a threshold every internal check of these stages would hold, in the worker only.
  return {
    plan: {
      requiredAuthorization: authorizationFor('plan'),
      requiredProjectParam: 'projectId',
      internalActions: AGENT_PATH_INTERNAL_ACTIONS.plan,
      run: async (context) =>
        inStage(context, () => pathFor(context).handlers.plan),
    },
    code: {
      requiredAuthorization: authorizationFor('code'),
      requiredProjectParam: 'projectId',
      internalActions: AGENT_PATH_INTERNAL_ACTIONS.code,
      run: async (context) =>
        inStage(context, () => pathFor(context).handlers.code),
    },
    test: {
      requiredAuthorization: authorizationFor('test'),
      requiredProjectParam: 'projectId',
      internalActions: AGENT_PATH_INTERNAL_ACTIONS.test,
      run: async (context) =>
        inStage(context, () => pathFor(context).handlers.test),
    },
    review: {
      requiredAuthorization: authorizationFor('review'),
      requiredProjectParam: 'projectId',
      internalActions: AGENT_PATH_INTERNAL_ACTIONS.review,
      run: async (context) =>
        inStage(context, () => pathFor(context).handlers.review),
    },
  };
}

/**
 * The generated product's own acceptance leg, run in the sandbox **against one run's own tree**. The
 * workspace is a required constructor argument and is mounted at `/workspace` on every case, because a
 * case that runs without one scores the image's directory instead of the run's (§8, `2c9be5d`). With
 * no configured cases it reports a single `skipped` case — which the tester treats as *not passed*, so
 * an unconfigured acceptance suite can never let a run through (methodology M18).
 */
export class SandboxAcceptance implements AcceptancePort {
  constructor(
    private readonly runner: SandboxRunner,
    private readonly image: string,
    private readonly checks: readonly AgentPathCheck[],
    /** The run's own workspace, mounted at `/workspace`. Required: see the class comment. */
    private readonly workspace: string,
    private readonly egressAllowlist: readonly string[] = [],
  ) {
    if (workspace.trim() === '') {
      throw new Error(
        "SandboxAcceptance needs the run's own workspace: a case run with no workspace scores the image",
      );
    }
  }

  async results(
    beforeCase?: () => void,
    options?: { signal?: AbortSignal },
  ): Promise<readonly CheckResult[]> {
    if (this.checks.length === 0) {
      return [
        {
          name: 'acceptance',
          status: 'skipped',
          detail: 'no acceptance suite configured — a skip is not a pass',
        },
      ];
    }
    const results: CheckResult[] = [];
    for (const check of this.checks) {
      beforeCase?.();
      const result = await this.runner.run({
        image: this.image,
        command: [...check.command],
        // The case is about this run's tree, so it has to run *in* it.
        workspace: this.workspace,
        ...(this.egressAllowlist.length === 0
          ? {}
          : { egressAllowlist: [...this.egressAllowlist] }),
        // The attempt's abort, when the path has one: a cancel stops this case's command.
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      });
      results.push(
        !result.timedOut && result.exitCode === 0
          ? {
              name: `acceptance:${check.name}`,
              status: 'passed',
              detail: result.stdout.trim() || 'ok',
            }
          : {
              name: `acceptance:${check.name}`,
              status: 'failed',
              detail: result.timedOut
                ? `${check.name} timed out`
                : // stdout too: a test runner reports its failures there, not on stderr.
                  checkFailureReason(result),
            },
      );
    }
    return results;
  }
}

/** One provider's model environment, read from a prefix (`MODEL_`, `REVIEW_MODEL_`). */
export interface ModelEnv {
  provider: ProviderId;
  apiKey: string;
  baseUrl: string;
  model: string;
  /**
   * The model's published rate, USD per million tokens (`<prefix>PRICE_IN`/`<prefix>PRICE_OUT`).
   * Without it a model outside the built-in table is recorded at a cost of 0 when uncapped. With a
   * configured cost cap, a model with no exact pricing entry is refused before the provider call.
   */
  price?: { inputPerMillion: number; outputPerMillion: number; cachedInputPerMillion?: number };
}

const REQUIRED_PROVIDER_VARS = ['API_KEY', 'BASE_URL', 'NAME'] as const;

/** `<prefix>PRICE_IN` and `<prefix>PRICE_OUT` as a pair: both or neither, each a positive number. */
function readPrice(env: NodeJS.ProcessEnv, prefix: string): ModelEnv['price'] {
  const names = [`${prefix}PRICE_IN`, `${prefix}PRICE_OUT`] as const;
  const raw = names.map((name) => (env[name] ?? '').trim());
  if (raw.every((value) => value === '')) {
    return undefined;
  }
  const values = raw.map((value, index) => {
    const parsed = Number(value);
    if (value === '' || !Number.isFinite(parsed) || parsed <= 0) {
      throw new Error(
        `${names[index] ?? ''} must be a positive USD rate per million tokens, set together with ` +
          `${names.join(' and ')} (got '${value}')`,
      );
    }
    return parsed;
  });
  // The provider's prompt-cache rate, when it publishes one: optional, and never cheaper than declared.
  const cachedRaw = (env[`${prefix}PRICE_CACHED_IN`] ?? '').trim();
  const cached = Number(cachedRaw);
  if (cachedRaw !== '' && (!Number.isFinite(cached) || cached < 0)) {
    throw new Error(
      `${prefix}PRICE_CACHED_IN must be a non-negative USD rate per million tokens (got '${cachedRaw}')`,
    );
  }
  return {
    inputPerMillion: values[0] ?? 0,
    outputPerMillion: values[1] ?? 0,
    ...(cachedRaw === '' ? {} : { cachedInputPerMillion: cached }),
  };
}

function readModelGroup(env: NodeJS.ProcessEnv, prefix: string): ModelEnv | undefined {
  const providerVar = `${prefix}PROVIDER`;
  const required = REQUIRED_PROVIDER_VARS.map((suffix) => `${prefix}${suffix}`);
  const isSet = (name: string): boolean => (env[name] ?? '').trim() !== '';
  const present = [...required, providerVar].filter(isSet);
  if (present.length === 0) {
    return undefined;
  }
  const missing = required.filter((name) => !isSet(name));
  if (missing.length > 0) {
    // `PROVIDER` is the one optional member (`openai` by default); the other three are the group. A
    // set-but-incomplete group — including `PROVIDER` alone — is refused rather than treated as "no
    // second provider": a half-configured group is not a state a review can be argued from.
    throw new Error(
      `${prefix}* must be configured as a group — ${required.join(', ')} (and optionally ${providerVar}) — ` +
        `a partial group is refused (got only ${present.join(', ')}); the key is never echoed`,
    );
  }
  const apiKey = (env[`${prefix}API_KEY`] ?? '').trim();
  const baseUrl = (env[`${prefix}BASE_URL`] ?? '').trim();
  const model = (env[`${prefix}NAME`] ?? '').trim();
  const provider = ((env[`${prefix}PROVIDER`] ?? 'openai').trim() || 'openai') as ProviderId;
  if (provider !== 'openai' && provider !== 'anthropic') {
    throw new Error(
      `unsupported ${prefix}PROVIDER '${provider}': only 'openai' and 'anthropic' are wired`,
    );
  }
  const price = readPrice(env, prefix);
  return { provider, apiKey, baseUrl, model, ...(price === undefined ? {} : { price }) };
}

/**
 * The reviewer's model, or `undefined` when it is not configured. `REVIEW_MODEL_*` is accepted as a
 * **group**: a partial group (some but not all of the required variables) is refused at boot rather
 * than silently ignored, because "the second provider is half-configured" is not a state a review can
 * be argued from. `REVIEW_MODEL_API_KEY` matches the scrubber's sensitive-key pattern, so the key can
 * never appear in telemetry, and it is never included in an error here.
 */
export function loadReviewModelConfig(env: NodeJS.ProcessEnv = process.env): ModelEnv | undefined {
  return readModelGroup(env, 'REVIEW_MODEL_');
}

/**
 * A USD ceiling applied to every route the agent path uses. Each route (`provider|model`) is
 * accounted for separately, so one model cannot consume another's headroom; the bound is computed
 * from that route's own pricing entries (`docs/CACHING.md` §6).
 */
function readCostCaps(
  env: NodeJS.ProcessEnv,
  routes: readonly RouteKey[],
): Partial<Record<RouteKey, number>> | undefined {
  const raw = (env.MODEL_COST_CAP_USD ?? '').trim();
  if (raw === '') {
    return undefined;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`MODEL_COST_CAP_USD must be a positive number of USD (got '${raw}')`);
  }
  const caps: Partial<Record<RouteKey, number>> = {};
  for (const route of new Set(routes)) {
    caps[route] = value;
  }
  return caps;
}

function adapterFor(
  provider: ProviderId,
  config: { apiKey: string; baseUrl: string },
  transport: Transport,
): ProviderAdapter {
  return provider === 'anthropic'
    ? new AnthropicAdapter({ apiKey: config.apiKey, baseUrl: config.baseUrl, transport })
    : new OpenAiAdapter({ apiKey: config.apiKey, baseUrl: config.baseUrl, transport });
}

function gatewayFor(
  model: ModelEnv,
  tier: ModelTier,
  providerCaps: ProviderCostBudget | undefined,
  transport: Transport,
  maxTokens: number,
  unknownUsageSink: UnknownUsageSink | undefined,
  reservations: ReservationStore | undefined,
): ModelGateway {
  return new DefaultModelGateway({
    providers: { [model.provider]: adapterFor(model.provider, model, transport) },
    routes: { [tier]: [{ provider: model.provider, model: model.model }] },
    defaultMaxTokens: maxTokens,
    // The configured rate goes first, so it wins over a built-in entry for the same model.
    ...(model.price === undefined
      ? {}
      : {
          pricing: [
            { provider: model.provider, model: model.model, ...model.price },
            ...DEFAULT_PRICING,
          ],
        }),
    ...(providerCaps === undefined ? {} : { providerCaps }),
    // Attached only when the caller has a store. Absent keeps the in-memory behaviour exactly.
    ...(unknownUsageSink === undefined ? {} : { unknownUsageSink }),
    ...(reservations === undefined ? {} : { reservations }),
  });
}

/**
 * Two gateways — one per role — each routed at its own `{provider, model}`. A single gateway routed
 * at the coder's model answers a **review** call with the coder's model, so the declared-family
 * independence claim describes configuration that the call does not follow (L0 gap; Phase L1). Both
 * gateways share one `providerCaps` so a run's ceilings hold across roles, not per role.
 *
 * `unknownUsageSink`, when supplied, is the durable record of every attempt whose usage was never
 * reported (FA-024); `reservations`, when supplied, is the durable hold taken before every attempt
 * and settled or released afterwards. Either absent leaves the in-memory behaviour exactly as it was.
 */
export function createPathGateways(input: {
  coder: ModelEnv;
  reviewer: ModelEnv;
  tier: ModelTier;
  providerCaps?: ProviderCostBudget;
  transport?: Transport;
  maxTokens?: number;
  unknownUsageSink?: UnknownUsageSink;
  reservations?: ReservationStore;
}): { coder: ModelGateway; reviewer: ModelGateway } {
  const transport = input.transport ?? defaultTransport;
  const maxTokens = input.maxTokens ?? DEFAULT_AGENT_PATH_MAX_TOKENS;
  return {
    coder: gatewayFor(
      input.coder,
      input.tier,
      input.providerCaps,
      transport,
      maxTokens,
      input.unknownUsageSink,
      input.reservations,
    ),
    reviewer: gatewayFor(
      input.reviewer,
      input.tier,
      input.providerCaps,
      transport,
      maxTokens,
      input.unknownUsageSink,
      input.reservations,
    ),
  };
}

export interface AgentPathRuntimeDeps {
  pool: ReturnType<typeof createPool>;
  policy: Authorizer;
}

/**
 * Validates the agent path's model environment **without building any adapter**, so a malformed
 * `MODEL_*`/`REVIEW_MODEL_*` group can fail the boot before a database pool is opened (a pool that is
 * opened and then abandoned leaks its connection and keeps the process alive).
 */
export function validateAgentPathModelEnv(env: NodeJS.ProcessEnv): void {
  const coder = readModelGroup(env, 'MODEL_');
  if (coder === undefined) {
    throw new Error(
      'MODEL_API_KEY, MODEL_BASE_URL and MODEL_NAME are required when the agent path is configured',
    );
  }
  const reviewer = loadReviewModelConfig(env) ?? coder;
  // Called for its validation only: a bad `MODEL_COST_CAP_USD` is refused here rather than mid-run.
  void readCostCaps(env, [
    routeKey(coder.provider, coder.model),
    routeKey(reviewer.provider, reviewer.model),
  ]);
}

/**
 * The default ports: two gateways (coder and reviewer, each routed at its own model), the Docker
 * sandbox, Postgres-backed memory.
 *
 * When `REVIEW_MODEL_*` is **absent** the reviewer's gateway falls back to the coder's model, so the
 * reviewer slot's declared family is forced to the coder's. A separately-declared `reviewerFamily`
 * would otherwise let a coder model pass the path's independence check and review itself; forcing the
 * family makes the path report "not independent", so the degraded case cannot pass.
 */
/** The worker's model gateways: one per role, built once and shared by every subsystem that calls a model. */
export interface WorkerModelGateways {
  coder: ModelGateway;
  reviewer: ModelGateway;
  /** False when `REVIEW_MODEL_*` is absent and the reviewer gateway is the coder's model. */
  reviewerConfigured: boolean;
  tier: ModelTier;
  /**
   * The one per-route USD ceiling both gateways share, when `MODEL_COST_CAP_USD` configured one. The
   * concrete instance — not just `ProviderCostBudget` — because boot recovery re-applies a previous
   * process's open holds to it (`recover`), which only this implementation has.
   */
  providerCaps?: ProviderCostCaps;
}

/** The options that opt a store in. Absent, the worker's gateways behave exactly as before. */
export interface WorkerModelGatewayOptions {
  /** Durable record of an invoked attempt whose usage nobody reported (FA-024). */
  unknownUsageSink?: UnknownUsageSink;
  /** Durable hold taken before each provider attempt and settled/released afterwards. */
  reservations?: ReservationStore;
  /** Injectable transport for tests; defaults to the SSRF-guarded transport with the request timeout. */
  transport?: Transport;
}

/**
 * Builds the coder and reviewer gateways **once** for the whole worker. Every subsystem that calls a
 * model (the agent path, the research path) takes these, so `MODEL_COST_CAP_USD` is one ceiling per
 * route for the process: a second subsystem building its own `ProviderCostCaps` would get a second,
 * independent ceiling on the same route, and the operator's cap would silently double.
 */
/**
 * How long one model request may take (`MODEL_REQUEST_TIMEOUT_MS`). The transport's own default is
 * 30 s, and a reasoning model spends longer than that thinking over a large prompt — measured: every
 * research extraction of a 24k-character page was aborted at 30 s. The same figure as the benchmark's
 * measured live timeout.
 */
export const DEFAULT_MODEL_REQUEST_TIMEOUT_MS = 180_000;

export function createWorkerModelGateways(
  env: NodeJS.ProcessEnv,
  maxTokens?: number,
  options: WorkerModelGatewayOptions = {},
): WorkerModelGateways {
  const tier: ModelTier = 'L';
  const timeoutMs = readInt(env, 'MODEL_REQUEST_TIMEOUT_MS', DEFAULT_MODEL_REQUEST_TIMEOUT_MS, 1);
  const coder = readModelGroup(env, 'MODEL_');
  if (coder === undefined) {
    throw new Error(
      'MODEL_API_KEY, MODEL_BASE_URL and MODEL_NAME are required when the agent path or the research path is configured',
    );
  }
  const reviewerModel = loadReviewModelConfig(env);
  const reviewer = reviewerModel ?? coder;
  const caps = readCostCaps(env, [
    routeKey(coder.provider, coder.model),
    routeKey(reviewer.provider, reviewer.model),
  ]);
  // Built here, not inside `createPathGateways`, so this process can keep the concrete instance: boot
  // recovery re-applies a previous process's open holds to exactly this ceiling.
  const providerCaps = caps === undefined ? undefined : new ProviderCostCaps(caps);
  const gateways = createPathGateways({
    coder,
    reviewer,
    tier,
    ...(providerCaps === undefined ? {} : { providerCaps }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(options.unknownUsageSink === undefined
      ? {}
      : { unknownUsageSink: options.unknownUsageSink }),
    ...(options.reservations === undefined ? {} : { reservations: options.reservations }),
    transport: options.transport ?? guardedTransport({ timeoutMs }),
  });
  return {
    ...gateways,
    reviewerConfigured: reviewerModel !== undefined,
    tier,
    ...(providerCaps === undefined ? {} : { providerCaps }),
  };
}

export function defaultAgentPathPorts(
  env: NodeJS.ProcessEnv,
  deps: AgentPathRuntimeDeps,
  config: AgentPathWorkerConfig,
  gateways: WorkerModelGateways = createWorkerModelGateways(env, config.maxTokens),
): AgentPathPorts {
  const tier = gateways.tier;
  // No `REVIEW_MODEL_*` means the reviewer *is* the coder: the family must say so, or the path's
  // independence check is satisfied by configuration the run does not follow.
  const reviewerFamily = gateways.reviewerConfigured ? config.reviewerFamily : config.coderFamily;

  return {
    coder: { family: config.coderFamily, tier, model: gateways.coder },
    reviewer: { family: reviewerFamily, tier, model: gateways.reviewer },
    policy: deps.policy,
    // The guard root, so a check's workspace (under `<root>/runs/<runId>/workspace`) can be mounted;
    // without it every request that carries a workspace is refused before a container starts.
    runner: new WorkspaceOwnedRunner({
      workspaceRoot: config.root,
      ...egressRunnerConfig(config.egress),
    }),
    // One leg per run, each in that run's own tree. A single shared instance was the residual defect:
    // it ran every case with no workspace *and* its runner had no guard root, so a workspace could not
    // even have been mounted on it.
    acceptance: (workspaceDir: string) =>
      new SandboxAcceptance(
        new WorkspaceOwnedRunner({
          workspaceRoot: config.root,
          ...egressRunnerConfig(config.egress),
        }),
        config.image,
        config.acceptance,
        workspaceDir,
        config.egressAllowlist,
      ),
    memory: new MemoryGovernor({ store: new PostgresKnowledgeStore(deps.pool) }),
  };
}
