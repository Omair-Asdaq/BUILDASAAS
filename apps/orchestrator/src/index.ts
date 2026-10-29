import { Orchestrator, fixedVerifier, meshFromRoster } from '@buildasaas/agent-runtime';
import type { AgentMesh, RosterExecutor } from '@buildasaas/agent-runtime';
import type { MemoryGovernor } from '@buildasaas/memory';
import { Tracer } from '@buildasaas/observability';
import { PolicyEngine } from '@buildasaas/policy';
import { RunExecutor } from '@buildasaas/runtime';
import type { RunExecutorDeps, RunRequest } from '@buildasaas/runtime';
import type { RunKind } from '@buildasaas/shared-types';
import { BullMqEngine, WORKFLOW_QUEUE } from '@buildasaas/workflow';
import type { WorkflowEngine, WorkflowEngineOptions } from '@buildasaas/workflow';

import { loadQueueConfig } from './config.js';

export * from './config.js';
export * from './embedder.js';
export * from './gateway.js';
export * from './memory.js';
export * from './prompts.js';
export * from './stages.js';
export * from './workers.js';

export const APP_NAME = 'orchestrator';

/** Default development policy: reads and sandbox execution are allowed; all else is denied. */
export function devPolicy(): PolicyEngine {
  return new PolicyEngine({ allowedActions: ['read', 'sandbox_exec'] });
}

export function buildExecutor(deps: Omit<RunExecutorDeps, 'tracer'> & { tracer?: Tracer }): RunExecutor {
  return new RunExecutor({
    tracer: deps.tracer ?? new Tracer(),
    policy: deps.policy,
    eventLog: deps.eventLog,
    handlers: deps.handlers,
    effects: deps.effects,
    runs: deps.runs,
    // Required on `RunExecutorDeps`, so it is forwarded rather than dropped: a boundary built here
    // without one could not substantiate a `trusted` claim (R18–R20).
    resolveProvenance: deps.resolveProvenance,
    ...(deps.orchestrator === undefined ? {} : { orchestrator: deps.orchestrator }),
    ...(deps.memory === undefined ? {} : { memory: deps.memory }),
    ...(deps.alerts === undefined ? {} : { alerts: deps.alerts }),
    ...(deps.alertRules === undefined ? {} : { alertRules: deps.alertRules }),
  });
}

/**
 * The control plane engine. When the deployment keeps a run record, pass its resolver so `status()`
 * reports what happened to the **run** rather than what happened to the job (R60).
 */
export function createEngine(
  redisUrl: string,
  options: WorkflowEngineOptions = {},
): BullMqEngine<RunRequest> {
  return new BullMqEngine<RunRequest>(redisUrl, WORKFLOW_QUEUE, loadQueueConfig(), options);
}

/**
 * The producer needs only to record intent; `PostgresRunStore` satisfies this structurally, so the
 * app does not have to reach for the database package to enqueue a run.
 */
export interface RunIntentStore {
  requestNew(input: {
    runId: string;
    kind: RunKind;
    actor: string;
    productId?: string;
  }): Promise<boolean>;
}

/** A caller-supplied ID is already reserved; no new work was enqueued. */
export class RunAlreadyExistsError extends Error {
  constructor(runId: string) {
    super(`run '${runId}' already exists`);
    this.name = 'RunAlreadyExistsError';
  }
}

/**
 * The producer side of a run: record the intent, then enqueue the immutable request.
 *
 * The intent row is written **first**, and it is not something the worker reads — the request still
 * travels in the payload (ADR 0010) — so no write-then-enqueue race is reintroduced. It exists so
 * that a job lost between here and the worker leaves a `pending` run instead of no trace at all
 * (R55), which is what a reconciler can then find (R56). A conflicting ID is rejected atomically.
 */
export async function startRun(
  engine: WorkflowEngine<RunRequest>,
  runs: RunIntentStore,
  request: RunRequest,
): Promise<void> {
  const created = await runs.requestNew({
    runId: request.runId,
    kind: request.kind,
    actor: request.actor,
    ...(request.productId === undefined ? {} : { productId: request.productId }),
  });
  if (!created) {
    throw new RunAlreadyExistsError(request.runId);
  }
  await engine.start({ runId: request.runId, request });
}

/**
 * A generic worker body for the roster: echo the skill and payload. Replace per-role with real
 * agent logic; the control path (single orchestrator → specialist → review) stays the same.
 */
export const echoWorker: RosterExecutor = (card, skillId, payload) =>
  Promise.resolve({ by: card.id, skillId, payload });

export interface AgentExecutorOptions {
  verifierScore?: number;
  mesh?: AgentMesh;
  /** Memory governor; when present the orchestrator retrieves, observes and feeds back per stage. */
  memory?: MemoryGovernor;
  /** Project id recorded on observations, so they can become project knowledge. */
  projectId?: string;
}

/**
 * Build a run executor wired to the agent mesh: a capable stage is dispatched by the orchestrator
 * to a specialist agent and reviewed by an independent reviewer before it is accepted.
 */
export function buildAgentExecutor(
  deps: Omit<RunExecutorDeps, 'tracer' | 'orchestrator'>,
  worker?: RosterExecutor,
  options: AgentExecutorOptions = {},
): RunExecutor {
  const reviewScore = options.verifierScore ?? 0.8;
  // The default (placeholder) roster worker must answer a review dispatch with a score. Without one
  // the orchestrator's own verifier would stand in, which is a *self*-review and is refused (Phase
  // 3b) — so the app's default wiring would never accept a stage. A real deployment replaces this
  // worker; the score it returns is what makes the dispatched reviewer an actual reviewer.
  const rosterWorker: RosterExecutor =
    worker ??
    ((card, skillId, payload) =>
      Promise.resolve(
        skillId === 'review-artifact'
          ? { by: card.id, skillId, payload, score: reviewScore }
          : { by: card.id, skillId, payload },
      ));
  const mesh = options.mesh ?? meshFromRoster(rosterWorker, { resolveProvenance: deps.resolveProvenance });
  const orchestrator = new Orchestrator(mesh, fixedVerifier(options.verifierScore ?? 0.8), {
    ...(options.memory === undefined ? {} : { memory: options.memory }),
    ...(options.projectId === undefined ? {} : { projectId: options.projectId }),
  });
  return buildExecutor({
    ...deps,
    orchestrator,
    ...(options.memory === undefined ? {} : { memory: options.memory }),
  });
}
