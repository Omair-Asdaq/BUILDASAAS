import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DeploymentService,
  DockerImageBuilder,
  ENVIRONMENTS,
  createDeploymentProvider,
  deploymentStageHandlers,
  loadDeploymentConfigIfConfigured,
} from '@buildasaas/deployment';
import type { DeploymentConfig, DeploymentServiceDeps, Environment } from '@buildasaas/deployment';
import {
  MemoryGovernor,
  PostgresApprovalStore,
  PostgresDeploymentStore,
  PostgresEffectLedger,
  PostgresEpochStore,
  PostgresEventLog,
  PostgresKillSwitchStore,
  PostgresKnowledgeStore,
  PostgresProvenanceStore,
  PostgresReservationStore,
  PostgresRunStore,
  PostgresUnknownUsageStore,
  createPool,
  loadDatabaseUrl,
  runMigrations,
} from '@buildasaas/memory';
import { Tracer, describeError } from '@buildasaas/observability';
import { loadPolicyEngine } from '@buildasaas/policy';
import { HttpSourceFetcher, PoliteFetcher } from '@buildasaas/research';
import { RunExecutor } from '@buildasaas/runtime';
import type { RunRequest, RunVerdict, StageHandler, StageSpec } from '@buildasaas/runtime';
import { BullMqEngine, WORKFLOW_QUEUE, createWorker, loadRedisUrl } from '@buildasaas/workflow';

import {
  createAgentPathHandlers,
  createWorkerModelGateways,
  defaultAgentPathPorts,
  loadAgentPathWorkerConfig,
  readList,
  runWorkspaceSegment,
  validateAgentPathModelEnv,
} from './agent-path.js';
import { PACKAGE_STAGE, PACKAGE_STAGE_SPEC, createPackageHandler, loadReleaseConfig } from './release.js';
import type { WorkerModelGateways } from './agent-path.js';
import { createResearchHandlers, loadResearchConfig } from './research-path.js';
import type { BuildQueue, ResearchWorkerConfig } from './research-path.js';
import { coveringApproval } from './approval-covers.js';
import { DEFAULT_APPROVAL_TIMEOUT_MS, DurableApprovalHandoff } from './approval-handoff.js';
import { buildProcessor, eventLogAlertSink } from './index.js';
import { createBoundFinish, createBoundStart, loadDeliveryIdentityMode } from './bound-start.js';
import { EFFECT_CLAIM_EPOCH, enforceDrain, loadDrainMode } from './drain.js';
import { WebhookNotifier, breakerTripAlert, loadNotifyConfig, notifyingSink } from './notifier.js';
import { KILL_SWITCH_REFRESH_MS, KillSwitchSnapshot } from './kill-switches.js';
import { loadStageHandlers } from './handlers.js';
import { parseProjectIds, projectAuthorizer } from './projects.js';
import { startPendingDispatcher, submitPendingRun } from './pending-dispatch.js';
import { MAINTENANCE_JOB, runScheduledMaintenance, scheduleMaintenance } from './maintenance.js';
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
import { recoverOpenHolds } from './reservations.js';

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

/** Start a consuming worker only after all required scheduling has succeeded. */
export async function startScheduledConsumer<T>(schedule: () => Promise<void>, start: () => T): Promise<T> {
  await schedule();
  return start();
}

export async function bootstrapWorker(
  env: NodeJS.ProcessEnv = process.env,
  options: WorkerBootstrapOptions = {},
): Promise<WorkerRuntime> {
  const databaseUrl = loadDatabaseUrl(env);
  const redisUrl = loadRedisUrl(env);
  const queueName = options.queueName ?? WORKFLOW_QUEUE;
  const deliveryIdentityMode = loadDeliveryIdentityMode(env);
  if (deliveryIdentityMode === 'strict' && queueName.trim() === '') {
    throw new Error('bound delivery identity requires a non-empty worker queue');
  }

  // Configuration that can throw is validated **before** any connection is opened: a boot that opens
  // a pool and then throws on a later loader leaks the connection and leaves a process that cannot
  // exit (audit C4). These loaders are pure — they read the environment and refuse a bad value.
  // The policy consults the operator's kill switches (the `kill_switch` table) on every decision.
  // The snapshot is attached to the store once the pool exists and refreshed before every run and on
  // a short timer, so an engaged switch stops new stages within seconds.
  const liveSwitches = new KillSwitchSnapshot();
  const policy = loadPolicyEngine(env, { liveKillSwitches: () => liveSwitches.current() });
  const deploymentConfig = loadDeploymentConfigIfConfigured(env);
  // The worker-side half of the single-operator ownership allowlist. Empty keeps the prior
  // caller-supplied scope; a configured list refuses an unowned or unscoped run before any stage.
  const allowedProjectIds = parseProjectIds(env.WORKER_PROJECT_IDS);
  const agentPathConfig = loadAgentPathWorkerConfig(env);
  const researchConfig = loadResearchConfig(env);
  const releaseConfig = loadReleaseConfig(env);
  if (releaseConfig !== undefined && (deploymentConfig === undefined || agentPathConfig === undefined)) {
    // A release builds an agent-path workspace and hands it to the deployment subsystem: without either,
    // a `package` stage could do nothing but fail, so the combination is refused at boot.
    throw new Error('RELEASE_PROJECT_ID needs both DEPLOYMENT_PROVIDER and AGENT_PATH_ROOT configured');
  }
  if (agentPathConfig !== undefined || researchConfig !== undefined) {
    // The MODEL_*/REVIEW_MODEL_* group both paths call through is validated here too, so a malformed
    // group does not surface only after the pool is open.
    validateAgentPathModelEnv(env);
  }

  const pool = createPool(databaseUrl);
  // Cleanups are registered as resources open, so a failure anywhere in the build closes whatever was
  // already opened (the BullMQ worker and ioredis hold the event loop open — without this the process
  // hangs rather than exiting).
  const cleanups: Array<() => Promise<void>> = [() => pool.end()];
  try {
    await runMigrations(pool, { effectEpochDrainAcknowledged: env.MIGRATION_EFFECT_EPOCH_DRAINED === '1' });

    liveSwitches.attach(new PostgresKillSwitchStore(pool));
    await liveSwitches.refresh();
    const refreshTimer = setInterval(() => {
      void liveSwitches.refresh();
    }, KILL_SWITCH_REFRESH_MS);
    refreshTimer.unref();
    cleanups.push(() => {
      clearInterval(refreshTimer);
      return Promise.resolve();
    });

    const eventLog = new PostgresEventLog(pool);
    const effects = new PostgresEffectLedger(pool);
    const runs = new PostgresRunStore(pool);
    // Constructed once each and passed in, rather than rebuilt per subsystem: two provenance/approval
    // stores over the same pool are the same connection costs spent twice for no benefit.
    const provenance = new PostgresProvenanceStore(pool);
    const approvalStore = new PostgresApprovalStore(pool);
    // One governor for both the remediation knowledge sink and the maintenance sweep.
    const knowledge = new MemoryGovernor({ store: new PostgresKnowledgeStore(pool) });

    // What a human must see — a raised approval, an alert — is recorded on the event log and, where a
    // webhook is configured, also posted to a channel someone watches (R26, R39/R40).
    const notifyConfig = loadNotifyConfig(env);
    const notifier = notifyConfig === undefined ? undefined : new WebhookNotifier(notifyConfig);
    const watched =
      notifier === undefined ? eventLog : notifyingSink(eventLog, notifier);
    const alertSink = eventLogAlertSink(watched);

    // Human decisions go through the durable inbox the operator console reads: a gate writes a
    // pending approval row and event commit together; optional notification follows the commit.
    const handoff = new DurableApprovalHandoff({
      records: approvalStore,
      ...(notifier === undefined ? {} : { notifier }),
      timeoutMs: readApprovalTimeoutMs(env),
    });

    const deployment = buildDeployment(
      deploymentConfig,
      env,
      pool,
      policy,
      eventLog,
      provenance,
      approvalStore,
      handoff,
    );

    // A deployment stage's key must not silently shadow a handler from WORKER_HANDLERS: which one ran
    // would be a coin toss, and the loser's absence would be invisible.
    const handlers = { ...(options.handlers ?? {}) };
    for (const [stage, handler] of Object.entries(deployment?.handlers ?? {})) {
      if (Object.hasOwn(handlers, stage)) {
        throw new Error(
          `worker: stage '${stage}' is registered both by WORKER_HANDLERS and by the deployment subsystem`,
        );
      }
      handlers[stage] = handler;
    }

    // The agent path is a subsystem like deployment: it contributes plan/code/test/review to the same
    // registry the worker loads through WORKER_HANDLERS, so the path is reachable from a running worker.
    // A duplicate key is a coin toss about which handler ran, so it is refused the same way.
    // One set of model gateways for every subsystem that calls a model, so MODEL_COST_CAP_USD is one
    // ceiling per route for the whole worker rather than one per subsystem. Two opt-in stores are
    // attached here because this process owns a pool: an attempt whose usage was never reported is
    // recorded durably (FA-024), and open reservations are held durably too. Settled spend is not
    // restored after restart, and caps are not shared across worker processes (FA-054).
    const reservationStore = new PostgresReservationStore(pool);
    const gateways =
      agentPathConfig !== undefined || researchConfig !== undefined
        ? createWorkerModelGateways(env, agentPathConfig?.maxTokens, {
            unknownUsageSink: new PostgresUnknownUsageStore(pool),
            reservations: reservationStore,
          })
        : undefined;
    if (gateways !== undefined) {
      // Before anything consumes: the holds a previous process left open are re-applied to this
      // process's cost caps, so a route starts with less headroom instead of restored headroom. A
      // store that cannot be read throws and fails the boot rather than starting in the dark.
      const recovered = await recoverOpenHolds(reservationStore, gateways.providerCaps);
      console.log(
        `worker: ${recovered.recovered} of ${recovered.holds} open provider-cost hold(s) re-applied — ` +
          `${recovered.recoveredUsd.toFixed(6)} USD still reserved` +
          (recovered.skipped === 0 ? '' : `, ${recovered.skipped} on uncapped routes`),
      );
    }
    const agentPath = buildAgentPathWiring(
      agentPathConfig,
      env,
      pool,
      policy,
      handoff,
      gateways,
      eventLog,
      // The same intent the executor's stage boundaries read: an operator's cancellation stops an
      // agent-path run before its next revision, not only between stages.
      (runId) => runs.cancelRequested(runId),
    );
    // Internal runs retain their complete request and queue identity in the same database insert.
    // The dispatcher uses this producer to submit pending requests to the worker's queue.
    const producer = new BullMqEngine<RunRequest>(redisUrl, queueName);
    cleanups.push(() => producer.close());
    // The token-aware ledger cannot share a queue with an older build: an old worker's completion
    // ignores `owner_token`. This refuses to start consuming until the queue is drained across that
    // boundary, and records the epoch so later replicas of this build are not blocked.
    const drain = await enforceDrain({
      mode: loadDrainMode(env),
      probe: producer,
      epochs: new PostgresEpochStore(pool),
      queueName,
    });
    if (drain.checked) {
      console.log(
        `worker: drain check passed on '${queueName}' at epoch ${EFFECT_CLAIM_EPOCH} ` +
          `(previously '${drain.previousEpoch ?? 'unrecorded'}')`,
      );
    }
    const runQueue: RepairQueue = {
      submit: (request) => submitPendingRun(runs, producer, request),
    };
    // A build starts from an approved scope only where the agent path can run it, and is released where
    // this worker releases builds.
    const research = buildResearchWiring(
      researchConfig,
      policy,
      gateways,
      knowledge,
      handoff,
      agentPath === undefined ? undefined : runQueue,
      releaseConfig === undefined ? [] : [PACKAGE_STAGE_SPEC],
    );
    // From a reviewed build to a release run (B3): the image is built offline from the run's workspace,
    // and the deployment subsystem decides, deploys and verifies.
    const release =
      releaseConfig === undefined || agentPathConfig === undefined || deploymentConfig === undefined
        ? undefined
        : {
            [PACKAGE_STAGE]: createPackageHandler(releaseConfig, {
              builder: new DockerImageBuilder(),
              workspaceOf: (runId) =>
                join(agentPathConfig.root, 'runs', runWorkspaceSegment(runId), 'workspace'),
              events: eventLog,
              queue: runQueue,
              actor: deploymentConfig.actor,
              // The same engine every other subsystem consults, so a configured registry push has to be
              // granted `egress` like any other outbound action.
              policy,
            }),
          };
    for (const [stage, handler] of [
      ...Object.entries(agentPath ?? {}),
      ...Object.entries(research ?? {}),
      ...Object.entries(release ?? {}),
    ]) {
      if (Object.hasOwn(handlers, stage)) {
        throw new Error(
          `worker: stage '${stage}' is registered by more than one subsystem or handler module`,
        );
      }
      handlers[stage] = handler;
    }

    const boundStart = createBoundStart(deliveryIdentityMode, runs, queueName);
    const boundFinish = createBoundFinish(deliveryIdentityMode, runs, queueName);
    const executor = new RunExecutor({
      tracer: new Tracer(),
      policy,
      eventLog,
      effects,
      runs,
      ...(boundStart === undefined ? {} : { boundStart }),
      ...(boundFinish === undefined ? {} : { boundFinish }),
      ...(deliveryIdentityMode === 'legacy' ? { atomicFinish: (request: RunRequest, status: RunVerdict,
        reason?: string, attempt?: number, preStart?: boolean) => runs.finishWithEvent({ runId: request.runId, status,
          ...(reason === undefined ? {} : { reason }), ...(attempt === undefined ? {} : { attempt }),
          ...(preStart === undefined ? {} : { preStart }) }) } : {}),
      handlers,
      alerts: alertSink,
      // Resolved, never declared: a stage's `trusted` claim is substantiated against the provenance
      // table, so an unsubstantiated claim reads as untrusted and a live-system action is refused
      // (R18–R20). Required on the executor, so the running system cannot omit it.
      resolveProvenance: (provenanceId) => provenance.taintOf(provenanceId),
      // A stage the policy holds for a human (human-only mode, POLICY_APPROVAL_THRESHOLD, an
      // irreversible action) is asked in the same inbox, instead of ending the run with nothing to approve.
      approvals: handoff,
      // The product the durable intent row holds, so a queue payload edited after the row was written
      // cannot move the run to another product. Reads the row the same producer wrote; a run with no
      // record is a store error at `start`, not something this comparison has to decide.
      runProductOf: async (runId) => (await runs.get(runId))?.productId ?? null,
      // The same ownership boundary as the API, re-checked before any stage is claimed. Absent when
      // `WORKER_PROJECT_IDS` is unset, preserving local/dev behavior rather than silently granting.
      ...(allowedProjectIds.length === 0
        ? {}
        : { authorizeProject: projectAuthorizer(allowedProjectIds) }),
    });

    // The alert consumer (R26/R40): a repair task is a new run, queued through the same producer.
    const repairQueue: RepairQueue = runQueue;
    const remediationDeps: RemediationJobDeps = {
      eventLog,
      policy,
      killSwitches: new PostgresKillSwitchStore(pool),
      approvals: approvalStore,
      knowledge,
      // The rollback path exists only when a provider is configured; the repair path only when the
      // agent path is. Absent, the loop recommends and stops rather than improvising an action.
      ...(deployment === undefined
        ? {}
        : {
            rollback: {
              service: deployment.service,
              store: deployment.deployments,
              ...(deployment.provenanceId === undefined
                ? {}
                : { provenanceId: deployment.provenanceId }),
            },
          }),
      // A repair is settled from its run's status once the run has ended (B4).
      ...(agentPath === undefined ? {} : { repair: repairQueue, runs }),
    };

    const namedJobs: Record<string, () => Promise<void>> = {
      [RECONCILE_JOB]: () => runReconciliation({ runs }).then(() => undefined),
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
      // Rule 12 — the daily maintenance sweep. Registered by name so the scheduled job is handled
      // rather than treated as a run with no request, and scheduled below.
      [MAINTENANCE_JOB]: () =>
        runScheduledMaintenance({ pool, eventLog, governor: knowledge }).then(() => undefined),
    };

    // Retry attempts and backoff are applied by the producer when it adds the job; the consumer does
    // not need the queue retry policy, so it is not read here.
    const worker = await startScheduledConsumer(async () => {
      await scheduleReconciliation(redisUrl, queueName);
      if (deployment !== undefined) {
        await scheduleDeploymentReconciliation(redisUrl, queueName);
      }
      await scheduleRemediation(redisUrl, queueName);
      await scheduleMaintenance(redisUrl, queueName);
    }, () => createWorker<RunRequest>(
      redisUrl,
      buildProcessor(executor, namedJobs, { beforeRun: () => liveSwitches.refresh() }),
      {
        queueName,
        // A job name failing over and over is held by the breaker; the trip is an alert, so it reaches
        // the log, the remediation loop and the watched channel instead of only the queue's state.
        breaker: { onTrip: (trip) => alertSink.raise(breakerTripAlert(trip)) },
      },
    ));
    cleanups.push(() => worker.close());
    // Runs before the worker's close (cleanups run newest first): a job waiting on an approval would
    // otherwise hold the shutdown for the whole approval window.
    cleanups.push(() => {
      handoff.close();
      return Promise.resolve();
    });

    // This timer is independent of BullMQ scheduling: a pending request remains in PostgreSQL
    // until a worker starts it, so queue loss or a producer crash can be retried after restart.
    const stopPendingDispatcher = startPendingDispatcher(runs, producer, (error) => {
      console.error(`worker: pending dispatch failed: ${describeError(error)}`);
    });
    cleanups.push(() => { stopPendingDispatcher(); return Promise.resolve(); });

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
        // Newest first, each isolated: one failing close must not leave the later connections (Redis,
        // Postgres) open to hold the event loop. The first failure is still reported.
        let first: unknown;
        for (const cleanup of [...cleanups].reverse()) {
          try {
            await cleanup();
          } catch (error) {
            first ??= error;
          }
        }
        if (first !== undefined) {
          throw first instanceof Error ? first : new Error(describeError(first));
        }
      },
    };
  } catch (error) {
    // Close the resources that were opened before the failure, newest first, ignoring any secondary
    // failure — the original error is the one worth reporting.
    for (const cleanup of cleanups.reverse()) {
      await cleanup().catch(() => undefined);
    }
    throw error;
  }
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
  config: ReturnType<typeof loadAgentPathWorkerConfig>,
  env: NodeJS.ProcessEnv,
  pool: ReturnType<typeof createPool>,
  policy: ReturnType<typeof loadPolicyEngine>,
  handoff: DurableApprovalHandoff,
  gateways: WorkerModelGateways | undefined,
  eventLog: PostgresEventLog,
  /** The run record's cancellation intent, consulted before each revision of a run's code loop. */
  cancelRequested: (runId: string) => Promise<boolean>,
): Record<string, StageHandler> | undefined {
  if (config === undefined) {
    return undefined;
  }
  return createAgentPathHandlers(config, {
    ...defaultAgentPathPorts(env, { pool, policy }, config, gateways),
    approvals: handoff,
    // Every model call a run makes is recorded on the run's own event log, so its spend outlives the
    // process (the gateway's ledger is in memory and process-wide).
    usage: eventLog,
    beforeRevision: cancelRequested,
  });
}

/**
 * The research path's four stages (scope/collect/normalize/score), when `RESEARCH_PATH=1`. It reads
 * the web through the polite, guarded fetcher and extracts through the worker's coder gateway — the same
 * route, and the same cost ceiling, as the agent path.
 */
function buildResearchWiring(
  config: ResearchWorkerConfig | undefined,
  policy: ReturnType<typeof loadPolicyEngine>,
  gateways: WorkerModelGateways | undefined,
  knowledge: MemoryGovernor,
  approvals: DurableApprovalHandoff,
  builds: BuildQueue | undefined,
  buildStages: readonly StageSpec[],
): Record<string, StageHandler> | undefined {
  if (config === undefined || gateways === undefined) {
    return undefined;
  }
  return createResearchHandlers(config, {
    fetcher: new PoliteFetcher(new HttpSourceFetcher()),
    // The gateway routes the tier it was built for; extraction asks for its own, so it is pinned here.
    model: { complete: (request) => gateways.coder.complete({ ...request, tier: gateways.tier }) },
    policy,
    // Ranked problems are recorded as unverified discoveries with their sources (Phase 4).
    knowledge,
    // A scope drafted from the research waits in the same durable inbox as every other approval.
    approvals,
    // An approved scope becomes a build run (Phase 4 → Phase 3), where the agent path can run one.
    ...(builds === undefined ? {} : { builds }),
    ...(buildStages.length === 0 ? {} : { buildStages }),
  });
}

/**
 * The deployment wiring, when — and only when — deployment is configured.
 *
 * Unconfigured, the worker registers nothing deployment-related, so a deployment stage is a missing
 * handler and fails loudly. That is the same fail-closed shape as `WORKER_HANDLERS`: a worker should
 * not advertise work it cannot do.
 */
function buildDeployment(
  config: DeploymentConfig | undefined,
  env: NodeJS.ProcessEnv,
  pool: ReturnType<typeof createPool>,
  policy: ReturnType<typeof loadPolicyEngine>,
  eventLog: PostgresEventLog,
  provenance: PostgresProvenanceStore,
  approvalStore: PostgresApprovalStore,
  handoff: DurableApprovalHandoff,
): DeploymentWiring | undefined {
  if (config === undefined) {
    return undefined;
  }

  const provider = createDeploymentProvider(config);
  const deployments = new PostgresDeploymentStore(pool);
  const allowed = readEnvironments(env.DEPLOYMENT_ENVIRONMENTS);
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
    approvals: async ({ runId, operations }) =>
      coveringApproval(await approvalStore.listByRun(runId), operations),
  };

  // One service instance for the whole process: `DeploymentService` is stateless (every fact it reads
  // is in `deps.store`), so the alert consumer's rollback and every deployment stage share it rather
  // than each constructing a second one over the same deps.
  const service = new DeploymentService(deps);

  return {
    provider,
    deployments,
    service,
    ...(config.provenanceId === undefined ? {} : { provenanceId: config.provenanceId }),
    handlers: deploymentStageHandlers(deps, {
      stages: stages.length === 0 ? ['deploy'] : stages,
      actor: config.actor,
      ...(config.provenanceId === undefined ? {} : { provenanceId: config.provenanceId }),
      service,
      approvals: handoff,
    }),
  };
}

/**
 * The environments a principal may deploy into, validated against the known set: an unrecognised name
 * would silently grant nothing (or something unintended), so it is refused at boot.
 */
function readEnvironments(value: string | undefined): Environment[] {
  const entries = readList(value);
  const unknown = entries.filter((entry) => !(ENVIRONMENTS as readonly string[]).includes(entry));
  if (unknown.length > 0) {
    throw new Error(
      `unknown DEPLOYMENT_ENVIRONMENTS ${unknown.join(', ')}; known environments are ${ENVIRONMENTS.join(', ')}`,
    );
  }
  return entries as Environment[];
}

/** `APPROVAL_TIMEOUT_MS`: how long a raised approval waits for an operator before it escalates. */
function readApprovalTimeoutMs(env: NodeJS.ProcessEnv): number {
  const raw = env.APPROVAL_TIMEOUT_MS?.trim();
  if (raw === undefined || raw === '') {
    return DEFAULT_APPROVAL_TIMEOUT_MS;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`APPROVAL_TIMEOUT_MS must be a positive integer (got '${raw}')`);
  }
  return value;
}

function isInvokedDirectly(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url);
}

async function main(): Promise<void> {
  // Refuses when the registry is empty: a deployed worker must be able to execute the stages it is
  // given, and a silent empty registry turns every run into a failed stage (audit F8).
  const handlers = await loadStageHandlers(process.env.WORKER_HANDLERS);

  // Installed before the bootstrap (migrations, scheduling), which can take long enough for a signal
  // to land mid-way — and can hang outright on an unreachable Postgres or Redis.
  //   - During boot a signal exits at once: nothing has started consuming jobs, a half-open
  //     connection dies with the process, and waiting for a boot that may never finish is the hang
  //     this must avoid. A requested stop exits 0, so a supervisor does not read it as a crash.
  //   - After boot the first signal closes gracefully; a second forces the exit, as an operator
  //     pressing Ctrl+C twice expects.
  // Held in a box so the signal handler (installed first) sees the runtime once boot assigns it.
  const booted: { runtime?: WorkerRuntime } = {};
  let stopping = false;
  const onSignal = (signal: string): void => {
    if (stopping) {
      console.error(`worker: ${signal} again — forcing exit`);
      process.exit(1);
    }
    stopping = true;
    const runtime = booted.runtime;
    if (runtime === undefined) {
      console.log(`worker: ${signal} during boot — exiting`);
      process.exit(0);
    }
    console.log(`worker: ${signal} — shutting down`);
    runtime.close().then(
      () => process.exit(0),
      (error: unknown) => {
        console.error(`worker: shutdown failed: ${describeError(error)}`);
        process.exit(1);
      },
    );
  };
  process.on('SIGINT', () => {
    onSignal('SIGINT');
  });
  process.on('SIGTERM', () => {
    onSignal('SIGTERM');
  });

  const runtime = await bootstrapWorker(process.env, { handlers });
  booted.runtime = runtime;
  // The merged registry, not just WORKER_HANDLERS: the running worker also runs the deployment and
  // agent-path stages, so the count that matters is what the executor will actually dispatch.
  console.log(
    `worker ready — queue '${runtime.queueName}' with ${Object.keys(runtime.handlers).length} stage handler(s)`,
  );
  process.send?.({ type: 'buildasaas.ready', service: 'worker' });
}

if (isInvokedDirectly()) {
  main().catch((error: unknown) => {
    console.error(`worker: ${describeError(error)}`);
    // Explicit exit: `process.exitCode = 1` alone does not terminate a process with a live connection.
    process.exit(1);
  });
}
