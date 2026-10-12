import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { MemoryGovernor, PostgresKnowledgeStore } from '@buildasaas/memory';
import type { createPool } from '@buildasaas/memory';
import {
  AnthropicAdapter,
  DefaultModelGateway,
  OpenAiAdapter,
  ProviderCostCaps,
  defaultTransport,
  routeKey,
} from '@buildasaas/model-gateway';
import type {
  ModelGateway,
  ProviderAdapter,
  ProviderCostBudget,
  ProviderId,
  RouteKey,
  Transport,
} from '@buildasaas/model-gateway';
import { DockerSandboxRunner } from '@buildasaas/sandbox';
import type { SandboxRunner } from '@buildasaas/sandbox';
import { FileWorkspace, buildAgentPath } from '@buildasaas/runtime';
import type {
  AcceptancePort,
  AgentPathCheck,
  Authorizer,
  CheckResult,
  PathModelSlot,
  StageHandler,
} from '@buildasaas/runtime';
import type { ModelTier } from '@buildasaas/shared-types';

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
  maxRevisions: number;
  coderFamily: string;
  reviewerFamily: string;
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
}

export const DEFAULT_AGENT_PATH_MAX_REVISIONS = 3;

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

function readList(value: string | undefined): string[] {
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
    const check = entry as { name?: unknown; command?: unknown };
    if (typeof check.name !== 'string' || check.name.trim() === '') {
      throw new Error(`${name}: every check needs a name`);
    }
    if (!Array.isArray(check.command) || check.command.length === 0 || !check.command.every((part) => typeof part === 'string')) {
      throw new Error(`${name}: check '${check.name}' needs a non-empty command array of strings`);
    }
    return { name: check.name, command: check.command };
  });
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
  return {
    root: resolve(root),
    image,
    checks,
    acceptance: parseChecks(env.AGENT_PATH_ACCEPTANCE, 'AGENT_PATH_ACCEPTANCE'),
    egressAllowlist: readList(env.AGENT_PATH_EGRESS),
    maxRevisions: readInt(env, 'AGENT_PATH_MAX_REVISIONS', DEFAULT_AGENT_PATH_MAX_REVISIONS, 1),
    // Declared configuration, never inferred from the provider, the base URL or the model name.
    coderFamily: required(env, 'AGENT_PATH_CODER_FAMILY'),
    reviewerFamily: required(env, 'AGENT_PATH_REVIEWER_FAMILY'),
  };
}

/** A filesystem segment safe to interpolate into a path: a run id is untrusted input. */
function safeSegment(runId: string): string {
  const safe = runId.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+$/, '');
  return safe === '' ? 'run' : safe.slice(0, 128);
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

  const pathFor = (runId: string, params: Record<string, unknown>): ReturnType<typeof buildAgentPath> => {
    const existing = paths.get(runId);
    if (existing !== undefined) {
      return existing;
    }
    const spec = typeof params.spec === 'string' ? params.spec : '';
    if (spec.trim() === '') {
      throw new Error(`agent path: stage params for run '${runId}' must carry a non-empty 'spec'`);
    }
    const projectId = typeof params.projectId === 'string' ? params.projectId : undefined;
    const runRoot = join(config.root, 'runs', safeSegment(runId));
    const workspaceDir = join(runRoot, 'workspace');
    // The path snapshots the workspace before its first write, and a snapshot of a directory that
    // does not exist is an error rather than an empty baseline — so the directory is created here.
    mkdirSync(workspaceDir, { recursive: true });
    const built = buildAgentPath({
      coder: ports.coder,
      reviewer: ports.reviewer,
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
        maxRevisions: config.maxRevisions,
      },
      runId,
      actor: `agent-path:${runId}`,
      spec,
      ...(projectId === undefined ? {} : { projectId }),
      ...(ports.memory === undefined ? {} : { memory: ports.memory }),
    });
    paths.set(runId, built);
    return built;
  };

  return {
    plan: { run: (context) => pathFor(context.runId, context.params).handlers.plan.run(context) },
    code: { run: (context) => pathFor(context.runId, context.params).handlers.code.run(context) },
    test: { run: (context) => pathFor(context.runId, context.params).handlers.test.run(context) },
    review: { run: (context) => pathFor(context.runId, context.params).handlers.review.run(context) },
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
        'SandboxAcceptance needs the run\'s own workspace: a case run with no workspace scores the image',
      );
    }
  }

  async results(): Promise<readonly CheckResult[]> {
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
      const result = await this.runner.run({
        image: this.image,
        command: [...check.command],
        // The case is about this run's tree, so it has to run *in* it.
        workspace: this.workspace,
        ...(this.egressAllowlist.length === 0 ? {} : { egressAllowlist: [...this.egressAllowlist] }),
      });
      results.push(
        result.exitCode === 0
          ? { name: `acceptance:${check.name}`, status: 'passed', detail: result.stdout.trim() || 'ok' }
          : {
              name: `acceptance:${check.name}`,
              status: 'failed',
              detail: result.timedOut ? `${check.name} timed out` : result.stderr.trim() || `exited ${result.exitCode}`,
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
}

const REQUIRED_PROVIDER_VARS = ['API_KEY', 'BASE_URL', 'NAME'] as const;

function readModelGroup(env: NodeJS.ProcessEnv, prefix: string): ModelEnv | undefined {
  const required = REQUIRED_PROVIDER_VARS.map((suffix) => `${prefix}${suffix}`);
  const present = required.filter((name) => (env[name] ?? '').trim() !== '');
  if (present.length === 0) {
    return undefined;
  }
  if (present.length < required.length) {
    // `PROVIDER` is the one optional member (`openai` by default); the other three are the group.
    throw new Error(
      `${prefix}* must be configured as a group — ${required.join(', ')} (and optionally ${prefix}PROVIDER) — ` +
        `a partial group is refused (got only ${present.join(', ')}); the key is never echoed`,
    );
  }
  const apiKey = (env[`${prefix}API_KEY`] ?? '').trim();
  const baseUrl = (env[`${prefix}BASE_URL`] ?? '').trim();
  const model = (env[`${prefix}NAME`] ?? '').trim();
  const provider = ((env[`${prefix}PROVIDER`] ?? 'openai').trim() || 'openai') as ProviderId;
  if (provider !== 'openai' && provider !== 'anthropic') {
    throw new Error(`unsupported ${prefix}PROVIDER '${provider}': only 'openai' and 'anthropic' are wired`);
  }
  return { provider, apiKey, baseUrl, model };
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
): ModelGateway {
  return new DefaultModelGateway({
    providers: { [model.provider]: adapterFor(model.provider, model, transport) },
    routes: { [tier]: [{ provider: model.provider, model: model.model }] },
    ...(providerCaps === undefined ? {} : { providerCaps }),
  });
}

/**
 * Two gateways — one per role — each routed at its own `{provider, model}`. A single gateway routed
 * at the coder's model answers a **review** call with the coder's model, so the declared-family
 * independence claim describes configuration that the call does not follow (L0 gap; Phase L1). Both
 * gateways share one `providerCaps` so a run's ceilings hold across roles, not per role.
 */
export function createPathGateways(input: {
  coder: ModelEnv;
  reviewer: ModelEnv;
  tier: ModelTier;
  providerCaps?: ProviderCostBudget;
  transport?: Transport;
}): { coder: ModelGateway; reviewer: ModelGateway } {
  const transport = input.transport ?? defaultTransport;
  return {
    coder: gatewayFor(input.coder, input.tier, input.providerCaps, transport),
    reviewer: gatewayFor(input.reviewer, input.tier, input.providerCaps, transport),
  };
}

export interface AgentPathRuntimeDeps {
  pool: ReturnType<typeof createPool>;
  policy: Authorizer;
}

/**
 * The default ports: two gateways (coder and reviewer, each routed at its own model), the Docker
 * sandbox, Postgres-backed memory. The reviewer's slot uses `REVIEW_MODEL_*` when it is configured
 * and the coder's model otherwise — a declared family that shares a model is still reported "not
 * independent" by the path, so the degraded case cannot pass.
 */
export function defaultAgentPathPorts(
  env: NodeJS.ProcessEnv,
  deps: AgentPathRuntimeDeps,
  config: AgentPathWorkerConfig,
): AgentPathPorts {
  const tier: ModelTier = 'L';
  const coder = readModelGroup(env, 'MODEL_');
  if (coder === undefined) {
    throw new Error('MODEL_API_KEY, MODEL_BASE_URL and MODEL_NAME are required when the agent path is configured');
  }
  const reviewer = loadReviewModelConfig(env) ?? coder;
  const caps = readCostCaps(env, [
    routeKey(coder.provider, coder.model),
    routeKey(reviewer.provider, reviewer.model),
  ]);
  const gateways = createPathGateways({
    coder,
    reviewer,
    tier,
    ...(caps === undefined ? {} : { providerCaps: new ProviderCostCaps(caps) }),
  });

  return {
    coder: { family: config.coderFamily, tier, model: gateways.coder },
    reviewer: { family: config.reviewerFamily, tier, model: gateways.reviewer },
    policy: deps.policy,
    // The guard root, so a check's workspace (under `<root>/runs/<runId>/workspace`) can be mounted;
    // without it every request that carries a workspace is refused before a container starts.
    runner: new DockerSandboxRunner({ workspaceRoot: config.root }),
    // One leg per run, each in that run's own tree. A single shared instance was the residual defect:
    // it ran every case with no workspace *and* its runner had no guard root, so a workspace could not
    // even have been mounted on it.
    acceptance: (workspaceDir: string) =>
      new SandboxAcceptance(
        new DockerSandboxRunner({ workspaceRoot: config.root }),
        config.image,
        config.acceptance,
        workspaceDir,
        config.egressAllowlist,
      ),
    memory: new MemoryGovernor({ store: new PostgresKnowledgeStore(deps.pool) }),
  };
}
