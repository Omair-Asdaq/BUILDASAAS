import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { MemoryGovernor, PostgresKnowledgeStore } from '@buildasaas/memory';
import type { createPool } from '@buildasaas/memory';
import {
  AnthropicAdapter,
  DefaultModelGateway,
  OpenAiAdapter,
  defaultTransport,
} from '@buildasaas/model-gateway';
import type { ModelGateway, ProviderAdapter, ProviderId } from '@buildasaas/model-gateway';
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
 * acceptance leg, the policy and memory are shared across runs; the workspace is not (each run gets
 * its own directory under `AGENT_PATH_ROOT`, so two runs cannot write over each other).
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
  acceptance: AcceptancePort;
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
      acceptance: ports.acceptance,
      config: {
        image: config.image,
        checks: config.checks,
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
 * The generated product's own acceptance leg, run in the sandbox. With no configured cases it
 * reports a single `skipped` case — which the tester treats as *not passed*, so an unconfigured
 * acceptance suite can never let a run through (methodology M18).
 */
export class SandboxAcceptance implements AcceptancePort {
  constructor(
    private readonly runner: SandboxRunner,
    private readonly image: string,
    private readonly checks: readonly AgentPathCheck[],
    private readonly egressAllowlist: readonly string[] = [],
  ) {}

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
function readModelEnv(
  env: NodeJS.ProcessEnv,
  prefix: string,
): { provider: ProviderId; apiKey: string; baseUrl: string; model: string } {
  const apiKey = (env[`${prefix}API_KEY`] ?? '').trim();
  const baseUrl = (env[`${prefix}BASE_URL`] ?? '').trim();
  const model = (env[`${prefix}NAME`] ?? '').trim();
  if (apiKey === '' || baseUrl === '' || model === '') {
    throw new Error(
      `${prefix}API_KEY, ${prefix}BASE_URL and ${prefix}NAME are all required when the agent path is configured (the value is never echoed)`,
    );
  }
  const provider = ((env[`${prefix}PROVIDER`] ?? 'openai').trim() || 'openai') as ProviderId;
  if (provider !== 'openai' && provider !== 'anthropic') {
    throw new Error(`unsupported ${prefix}PROVIDER '${provider}': only 'openai' and 'anthropic' are wired`);
  }
  return { provider, apiKey, baseUrl, model };
}

function adapterFor(
  provider: ProviderId,
  config: { apiKey: string; baseUrl: string },
): ProviderAdapter {
  return provider === 'anthropic'
    ? new AnthropicAdapter({ apiKey: config.apiKey, baseUrl: config.baseUrl, transport: defaultTransport })
    : new OpenAiAdapter({ apiKey: config.apiKey, baseUrl: config.baseUrl, transport: defaultTransport });
}

function gatewayFor(
  coder: { provider: ProviderId; apiKey: string; baseUrl: string; model: string },
  reviewer: { provider: ProviderId; apiKey: string; baseUrl: string; model: string },
  tier: ModelTier,
): ModelGateway {
  const providers: Partial<Record<ProviderId, ProviderAdapter>> = {};
  providers[coder.provider] = adapterFor(coder.provider, coder);
  if (reviewer.provider !== coder.provider || reviewer.apiKey !== coder.apiKey || reviewer.baseUrl !== coder.baseUrl) {
    providers[reviewer.provider] = adapterFor(reviewer.provider, reviewer);
  }
  return new DefaultModelGateway({
    providers,
    routes: { [tier]: [{ provider: coder.provider, model: coder.model }] },
  });
}

export interface AgentPathRuntimeDeps {
  pool: ReturnType<typeof createPool>;
  policy: Authorizer;
}

/**
 * The default ports: the real gateway, the Docker sandbox, Postgres-backed memory. The reviewer's
 * slot uses `REVIEW_MODEL_*` when it is configured and the coder's model otherwise — a declared
 * family that shares a model is still reported "not independent" by the path, so the degraded case
 * cannot pass.
 */
export function defaultAgentPathPorts(
  env: NodeJS.ProcessEnv,
  deps: AgentPathRuntimeDeps,
  config: AgentPathWorkerConfig,
): AgentPathPorts {
  const tier: ModelTier = 'L';
  const coder = readModelEnv(env, 'MODEL_');
  const reviewer = (env.REVIEW_MODEL_API_KEY ?? '').trim() === '' ? coder : readModelEnv(env, 'REVIEW_MODEL_');
  const gateway = gatewayFor(coder, reviewer, tier);

  return {
    coder: { family: config.coderFamily, tier, model: gateway },
    reviewer: { family: config.reviewerFamily, tier, model: gateway },
    policy: deps.policy,
    runner: new DockerSandboxRunner(),
    acceptance: new SandboxAcceptance(
      new DockerSandboxRunner(),
      config.image,
      config.acceptance,
      config.egressAllowlist,
    ),
    memory: new MemoryGovernor({ store: new PostgresKnowledgeStore(deps.pool) }),
  };
}
