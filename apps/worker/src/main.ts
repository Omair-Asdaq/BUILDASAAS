import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DeploymentService,
  createDeploymentProvider,
  deploymentStageHandlers,
  loadDeploymentConfigIfConfigured,
} from '@buildasaas/deployment';
import type { DeploymentServiceDeps, Environment } from '@buildasaas/deployment';
import {
  MemoryGovernor,
  PostgresApprovalStore,
  PostgresDeploymentStore,
  PostgresEffectLedger,
  PostgresEventLog,
  PostgresKillSwitchStore,
  PostgresKnowledgeStore,
  PostgresProvenanceStore,
  PostgresRunStore,
  createPool,
  loadDatabaseUrl,
  runMigrations,
} from '@buildasaas/memory';
import { Tracer, describeError } from '@buildasaas/observability';
import { loadPolicyEngine } from '@buildasaas/policy';
import { RunExecutor } from '@buildasaas/runtime';
import type { RunRequest, StageHandler } from '@buildasaas/runtime';
import { BullMqEngine, WORKFLOW_QUEUE, createWorker, loadRedisUrl } from '@buildasaas/workflow';

import { createAgentPathHandlers, defaultAgentPathPorts, loadAgentPathWorkerConfig } from './agent-path.js';
import { buildProcessor, eventLogAlertSink } from './index.js';
import { loadStageHandlers } from './handlers.js';
import { RECONCILE_JOB, runReconciliation, scheduleReconciliation } from './reconcile-job.js';
import {
  DEPLOYMENT_RECONCILE_JOB,
  runDeploymentReconciliation,
  scheduleDeploymentReconciliation,
} from './deployment-reconcile-job.js';
import {
  REMEDIATION_JOB,
  runScheduledRemediation,
  scheduleRemediation,
} from './remediation-job.js';
import type { RepairQueue, RemediationJobDeps } from './remediation-job.js';

type WorkerHandle = ReturnType<typeof createWorker<RunRequest>>;

/**
 * The assembler for the consumer side. Before this existed the worker was a library of builders with
 * no process to run them (audit finding C4).
 *
 * The executor is built with the **real** ledger, so the at-most-once guarantee is active in the
 * running system rather than only in tests — the audit found `effects` was supplied by nothing but
 * test code.
 */
export interface WorkerRuntime {
  readonly queueName: string;
  readonly pool: ReturnType<typeof createPool>;
  readonly eventLog: PostgresEventLog;
  readonly effects: PostgresEffectLedger;
  readonly runs: PostgresRunStore;
  readonly executor: RunExecutor;
  readonly worker: WorkerHandle;
  /** The registry the executor runs with: `WORKER_HANDLERS` merged with the registered subsystems. */
  readonly handlers: Record<string, StageHandler>;
  close(): Promise<void>;
}

export interface WorkerBootstrapOptions {
  /** Tests use a unique queue so a stale job cannot make an assertion ambiguous. */
  queueName?: string;
  /**
   * The stage handlers this worker can run. Empty by default: a stage with no handler fails loudly
   * rather than being skipped, which is the honest result for a body that is not wired yet.
   */
  handlers?: Record<string, StageHandler>;
}

export async function bootstrapWorker(
  env: NodeJS.ProcessEnv = process.env,
  options: WorkerBootstrapOptions = {},
): Promise<WorkerRuntime> {
  const databaseUrl = loadDatabaseUrl(env);
  const redisUrl = loadRedisUrl(env);
  const queueName = options.queueName ?? WORKFLOW_QUEUE;

  const pool = createPool(databaseUrl);
  try {
    await runMigrations(pool);
  } catch (error) {
    await pool.end();
    throw error;
  }

  const eventLog = new PostgresEventLog(pool);
  const effects = new PostgresEffectLedger(pool);
  const runs = new PostgresRunStore(pool);
  const provenance = new PostgresProvenanceStore(pool);
  const policy = loadPolicyEngine(env);
  const deployment = buildDeployment(env, pool, policy, eventLog);

  // A deployment stage's key must not silently shadow a handler from WORKER_HANDLERS: which one ran
  // would be a coin toss, and the loser's absence would be invisible.
  const handlers = { ...(options.handlers ?? {}) };
  for (const [stage, handler] of Object.entries(deployment?.handlers ?? {})) {
    if (handlers[stage] !== undefined) {
      throw new Error(
        `worker: stage '${stage}' is registered both by WORKER_HANDLERS and by the deployment subsystem`,
      );
    }
    handlers[stage] = handler;
  }

  // The agent path is a subsystem like deployment: it contributes plan/code/test/review to the same
  // registry the worker loads through WORKER_HANDLERS, so the path is reachable from a running worker.
  // A duplicate key is a coin toss about which handler ran, so it is refused the same way.
  const agentPath = buildAgentPathWiring(env, pool, policy);
  for (const [stage, handler] of Object.entries(agentPath ?? {})) {
    if (handlers[stage] !== undefined) {
      throw new Error(`worker: stage '${stage}' is registered by more than one subsystem or handler module`);
    }
    handlers[stage] = handler;
  }

  const executor = new RunExecutor({
    tracer: new Tracer(),
    policy,
    eventLog,
    effects,
    runs,
    handlers,
    alerts: eventLogAlertSink(eventLog),
    // Resolved, never declared: a stage's `trusted` claim is substantiated against the provenance
    // table, so an unsubstantiated claim reads as untrusted and a live-system action is refused
    // (R18–R20). Required on the executor, so the running system cannot omit it.
    resolveProvenance: (provenanceId) => provenance.taintOf(provenanceId),
  });

  // The alert consumer (R26/R40). A producer connection of its own, because a repair task is a new
  // run: it is enqueued on the same queue, under the invariant that the intent row is written first
  // (R55) and the request travels in the payload (ADR 0010).
  const remediationEngine = new BullMqEngine<RunRequest>(redisUrl, queueName);
  const repairQueue: RepairQueue = {
    request: (input) => runs.request(input),
    start: (input) => remediationEngine.start(input),
  };
  const remediationDeps: RemediationJobDeps = {
    eventLog,
    policy,
    killSwitches: new PostgresKillSwitchStore(pool),
    approvals: new PostgresApprovalStore(pool),
    knowledge: new MemoryGovernor({ store: new PostgresKnowledgeStore(pool) }),
    // The rollback path exists only when a provider is configured; the repair path only when the
    // agent path is. Absent, the loop recommends and stops rather than improvising an action.
    ...(deployment === undefined
      ? {}
      : {
          rollback: {
            service: deployment.service,
            store: deployment.deployments,
            ...(deployment.provenanceId === undefined ? {} : { provenanceId: deployment.provenanceId }),
          },
        }),
    ...(agentPath === undefined ? {} : { repair: repairQueue }),
  };

  const namedJobs: Record<string, () => Promise<void>> = {
    [RECONCILE_JOB]: () => runReconciliation({ runs, eventLog }).then(() => undefined),
    ...(deployment === undefined
      ? {}
      : {
          [DEPLOYMENT_RECONCILE_JOB]: () =>
            runDeploymentReconciliation({
              deployments: deployment.deployments,
              provider: deployment.provider,
              eventLog,
            }).then(() => undefined),
        }),
    // Serialized by an advisory lock inside: the loop's handled markers make a redelivery
    // idempotent, but only once the first worker has finished.
    [REMEDIATION_JOB]: () => runScheduledRemediation(pool, remediationDeps).then(() => undefined),
  };

  // Retry attempts and backoff are applied by the producer when it adds the job; the consumer does
  // not need the queue retry policy, so it is not read here.
  const worker = createWorker<RunRequest>(redisUrl, buildProcessor(executor, namedJobs), { queueName });

  // Register the sweeps, then let them run on the queue like any other job: a reconciler that nothing
  // schedules is the same gap this was meant to close.
  await scheduleReconciliation(redisUrl, queueName);
  if (deployment !== undefined) {
    await scheduleDeploymentReconciliation(redisUrl, queueName);
  }
  await scheduleRemediation(redisUrl, queueName);

  return {
    queueName,
    pool,
    eventLog,
    effects,
    runs,
    executor,
    worker,
    handlers,
    close: async () => {
      await worker.close();
      await remediationEngine.close();
      await pool.end();
    },
  };
}

interface DeploymentWiring {
  provider: ReturnType<typeof createDeploymentProvider>;
  deployments: PostgresDeploymentStore;
  /** The lifecycle service itself, so the alert consumer can perform a rollback through it. */
  service: DeploymentService;
  /** The deployment principal's provenance, reused for a rollback's live-system claim. */
  provenanceId?: string;
  handlers: Record<string, StageHandler>;
}

/**
 * The agent path's four stage handlers, when — and only when — the agent path is configured.
 * Unconfigured (`AGENT_PATH_ROOT` unset), it contributes nothing, so the previous behaviour is
 * unchanged and an agent-path stage is a missing handler that fails loudly.
 */
function buildAgentPathWiring(
  env: NodeJS.ProcessEnv,
  pool: ReturnType<typeof createPool>,
  policy: ReturnType<typeof loadPolicyEngine>,
): Record<string, StageHandler> | undefined {
  const config = loadAgentPathWorkerConfig(env);
  if (config === undefined) {
    return undefined;
  }
  return createAgentPathHandlers(config, defaultAgentPathPorts(env, { pool, policy }, config));
}

/**
 * The deployment wiring, when — and only when — deployment is configured.
 *
 * Unconfigured, the worker registers nothing deployment-related, so a deployment stage is a missing
 * handler and fails loudly. That is the same fail-closed shape as `WORKER_HANDLERS`: a worker should
 * not advertise work it cannot do.
 */
function buildDeployment(
  env: NodeJS.ProcessEnv,
  pool: ReturnType<typeof createPool>,
  policy: ReturnType<typeof loadPolicyEngine>,
  eventLog: PostgresEventLog,
): DeploymentWiring | undefined {
  const config = loadDeploymentConfigIfConfigured(env);
  if (config === undefined) {
    return undefined;
  }

  const provider = createDeploymentProvider(config);
  const deployments = new PostgresDeploymentStore(pool);
  const provenance = new PostgresProvenanceStore(pool);
  const approvalStore = new PostgresApprovalStore(pool);
  const allowed = readList(env.DEPLOYMENT_ENVIRONMENTS) as Environment[];
  const stages = readList(env.DEPLOYMENT_STAGES);

  const deps: DeploymentServiceDeps = {
    provider,
    policy,
    store: deployments,
    events: eventLog,
    // Resolved, never declared: the taint comes from the provenance table (R18–R20).
    resolveProvenance: (provenanceId) => provenance.taintOf(provenanceId),
    // Which environments this principal may deploy into. Configured rather than resolved, because this
    // repository has no role or capability store to resolve it from; a deployment with richer needs
    // supplies its own authority here instead.
    environments: () => Promise.resolve(allowed),
    // An approval is read from the records kept for the run, and it must name the operation — so
    // "approved something" is not "approved this".
    approvals: async ({ runId, operations }) => {
      const records = await approvalStore.listByRun(runId);
      const approved = records.find(
        (record) =>
          record.outcome === 'approved' &&
          record.actor !== null &&
          operations.every((operation) => record.operations.includes(operation)),
      );
      return approved === undefined
        ? { approved: false, by: null }
        : { approved: true, by: approved.actor };
    },
  };

  return {
    provider,
    deployments,
    // `DeploymentService` is stateless — every fact it reads is in `deps.store` — so the instance the
    // alert consumer holds is equivalent to the one each stage handler builds for itself.
    service: new DeploymentService(deps),
    ...(config.provenanceId === undefined ? {} : { provenanceId: config.provenanceId }),
    handlers: deploymentStageHandlers(deps, {
      stages: stages.length === 0 ? ['deploy'] : stages,
      actor: config.actor,
      ...(config.provenanceId === undefined ? {} : { provenanceId: config.provenanceId }),
    }),
  };
}

function readList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function isInvokedDirectly(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url);
}

async function main(): Promise<void> {
  // Refuses when the registry is empty: a deployed worker must be able to execute the stages it is
  // given, and a silent empty registry turns every run into a failed stage (audit F8).
  const handlers = await loadStageHandlers(process.env.WORKER_HANDLERS);
  const runtime = await bootstrapWorker(process.env, { handlers });
  console.log(
    `worker ready — queue '${runtime.queueName}' with ${Object.keys(handlers).length} stage handler(s)`,
  );

  // The BullMQ worker holds the event loop open; these make the shutdown explicit so a restart is
  // clean rather than a killed process.
  const shutdown = (signal: string): void => {
    console.log(`worker: ${signal} — shutting down`);
    void runtime.close().then(() => {
      process.exit(0);
    });
  };
  process.once('SIGINT', () => {
    shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    shutdown('SIGTERM');
  });
}

if (isInvokedDirectly()) {
  main().catch((error: unknown) => {
    console.error(`worker: ${describeError(error)}`);
    process.exitCode = 1;
  });
}
