import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DeploymentService,
  DockerImageBuilder,
  ENVIRONMENTS,
  createDeploymentProvider,
  deploymentStageHandlers,
  imageBuildStageHandlers,
  loadDeploymentConfigIfConfigured,
  loadImageBuildConfigIfConfigured,
  operateStageHandlers,
} from '@buildasaas/deployment';
import type { DeploymentConfig, DeploymentServiceDeps, Environment } from '@buildasaas/deployment';
import {
  MemoryGovernor,
  PostgresApprovalStore,
  PostgresDeploymentStore,
  PostgresEffectLedger,
  PostgresEventLog,
  PostgresKillSwitchStore,
  PostgresPolicyDecisionStore,
  PostgresKnowledgeStore,
  PostgresProvenanceStore,
  PostgresRunStore,
  createPool,
  loadDatabaseUrl,
  runMigrations,
} from '@buildasaas/memory';
import { Tracer, describeError } from '@buildasaas/observability';
import { createPhasePathHandlers, loadPhasePathConfig, modelSignalAxisDeriver } from '@buildasaas/pipeline';
import { loadPolicyEngine } from '@buildasaas/policy';
import { HttpSourceFetcher, HttpSearchTransport, PoliteFetcher, SEARCH_PROVIDER_HOSTS_ALL } from '@buildasaas/research';
import type { WebFetcher } from '@buildasaas/research';
import { RunExecutor } from '@buildasaas/runtime';
import type { RunRequest, StageHandler } from '@buildasaas/runtime';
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
import type { WorkerModelGateways } from './agent-path.js';
import { EventLogScopes } from './adopted-scope.js';
import { ResearchArtifactStore, createResearchHandlers, loadResearchConfig } from './research-path.js';
import type { ResearchWorkerConfig } from './research-path.js';
import { coveringApproval } from './approval-covers.js';
import { DEFAULT_APPROVAL_TIMEOUT_MS, DurableApprovalHandoff } from './approval-handoff.js';
import { buildMeshOrchestrator, loadMeshConfigIfConfigured } from './mesh-path.js';
import {
  createRetrievalEmbedder,
  loadSemanticRetrievalConfig,
} from './retrieval-embedder.js';
import { ARTIFACTS_FILE, FileArtifactStore } from './artifact-file.js';
import { buildProcessor, eventLogAlertSink } from './index.js';
import type { ImageBuilder } from '@buildasaas/deployment';
import { portfolioStageHandlers } from './portfolio-stage.js';
import { KILL_SWITCH_REFRESH_MS, KillSwitchSnapshot } from './kill-switches.js';
import { loadStageHandlers } from './handlers.js';
import { MAINTENANCE_JOB, runScheduledMaintenance, scheduleMaintenance } from './maintenance.js';
import { loadPolicyDecisionSink } from './policy-decisions.js';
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
  /**
   * Pre-built model gateways. Production omits this and the worker builds the configured routes;
   * tests inject a deterministic adapter so the full worker path can be exercised offline.
   */
  models?: WorkerModelGateways;
  /**
   * Test seam for the phase pipeline's web fetch. Production uses the polite/guarded fetcher.
   */
  phase?: { fetcher?: WebFetcher };
  /** Test seam for the image build stage; production builds a DockerImageBuilder from env. */
  image?: { builder?: ImageBuilder };
}

export async function bootstrapWorker(
  env: NodeJS.ProcessEnv = process.env,
  options: WorkerBootstrapOptions = {},
): Promise<WorkerRuntime> {
  const databaseUrl = loadDatabaseUrl(env);
  const redisUrl = loadRedisUrl(env);
  const queueName = options.queueName ?? WORKFLOW_QUEUE;

  // Configuration that can throw is validated **before** any connection is opened: a boot that opens
  // a pool and then throws on a later loader leaks the connection and leaves a process that cannot
  // exit (audit C4). These loaders are pure — they read the environment and refuse a bad value.
  // The policy consults the operator's kill switches (the `kill_switch` table) on every decision.
  // The snapshot is attached to the store once the pool exists and refreshed before every run and on
  // a short timer, so an engaged switch stops new stages within seconds.
  const liveSwitches = new KillSwitchSnapshot();
  // With POLICY_DECISIONS=persist every decision is queued here and written once the pool exists.
  const decisions = loadPolicyDecisionSink(env);
  const policy = loadPolicyEngine(env, {
    liveKillSwitches: () => liveSwitches.current(),
    ...(decisions === undefined ? {} : { sink: decisions }),
  });
  const deploymentConfig = loadDeploymentConfigIfConfigured(env);
  const agentPathConfig = loadAgentPathWorkerConfig(env);
  const researchConfig = loadResearchConfig(env);
  const meshConfig = loadMeshConfigIfConfigured(env);
  const phaseConfig = loadPhasePathConfig(env);
  const imageConfig = loadImageBuildConfigIfConfigured(env);
  const semanticConfig = loadSemanticRetrievalConfig(env);
  if (
    agentPathConfig !== undefined ||
    researchConfig !== undefined ||
    meshConfig !== undefined ||
    semanticConfig?.provider === 'gateway'
  ) {
    // The MODEL_*/REVIEW_MODEL_* group every path calls through is validated here too, so a malformed
    // group does not surface only after the pool is open.
    validateAgentPathModelEnv(env);
  }

  const pool = createPool(databaseUrl);
  // Cleanups are registered as resources open, so a failure anywhere in the build closes whatever was
  // already opened (the BullMQ worker and ioredis hold the event loop open — without this the process
  // hangs rather than exiting).
  const cleanups: Array<() => Promise<void>> = [() => pool.end()];
  try {
    await runMigrations(pool);

    if (decisions !== undefined) {
      decisions.attach(new PostgresPolicyDecisionStore(pool));
      // Before the pool closes (cleanups run newest first), so a decision made last is still written.
      cleanups.push(() => decisions.flush());
    }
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
    // One set of model gateways for every subsystem that calls a model, so MODEL_COST_CAP_USD is one
    // ceiling per route for the whole worker rather than one per subsystem. Built before the memory
    // governor because a gateway-backed embedder is part of that governor.
    const gateways =
      options.models ??
      (agentPathConfig !== undefined ||
      researchConfig !== undefined ||
      meshConfig !== undefined ||
      semanticConfig?.provider === 'gateway' ||
      phaseConfig?.modelAnalysis === true
        ? createWorkerModelGateways(env, agentPathConfig?.maxTokens)
        : undefined);
    const embedder =
      semanticConfig === undefined
        ? undefined
        : createRetrievalEmbedder(semanticConfig, gateways);
    const note = (type: string, reason: string): void => {
      void eventLog
        .append({ actor: 'system:memory', type, payload: { reason } })
        .catch(() => {});
    };
    // One governor for both the remediation knowledge sink and the maintenance sweep.
    const knowledge = new MemoryGovernor({
      store: new PostgresKnowledgeStore(pool, {
        ...(embedder === undefined ? {} : { embedder }),
        onEmbeddingError: (error) => note('memory.embedding_failed', error.message),
      }),
      ...(embedder === undefined ? {} : { embedder }),
      ...(semanticConfig === undefined
        ? {}
        : { embedTimeoutMs: semanticConfig.timeoutMs }),
      onRetrievalDegraded: (reason) => note('memory.retrieval_degraded', reason),
    });

    // Human decisions go through the durable inbox the operator console reads: a gate writes a
    // pending approval row, announces it on the event log and waits for the decision.
    const handoff = new DurableApprovalHandoff({
      records: approvalStore,
      announce: eventLog,
      timeoutMs: readApprovalTimeoutMs(env),
    });
    // An approved research scope is recorded here, and a build that adopts it reads it back — checked
    // against the approval that names it, so only an approved brief is ever built.
    const scopes = new EventLogScopes(eventLog, approvalStore);

    const artifactForRun =
      imageConfig === undefined
        ? undefined
        : (runId: string): FileArtifactStore =>
            new FileArtifactStore(
              join(
                imageConfig.guardRoot,
                'runs',
                runWorkspaceSegment(runId),
                ARTIFACTS_FILE,
              ),
              runId,
            );
    const deployment = buildDeployment(
      deploymentConfig,
      env,
      pool,
      policy,
      eventLog,
      provenance,
      approvalStore,
      handoff,
      artifactForRun,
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
    // The mesh is a library until a process constructs it; this is that construction. It uses the
    // same coder/reviewer routes as the agent path, so `MODEL_COST_CAP_USD` remains one ceiling per
    // route, and the same provenance store the executor resolves trust from.
    const mesh = (() => {
      if (meshConfig === undefined) {
        return undefined;
      }
      if (gateways === undefined) {
        throw new Error('AGENT_MESH: model gateways were not built');
      }
      return buildMeshOrchestrator(meshConfig, {
        gateways,
        memory: knowledge,
        resolveProvenance: (provenanceId) => provenance.taintOf(provenanceId),
      });
    })();
    const agentPath = buildAgentPathWiring(
      agentPathConfig,
      env,
      pool,
      policy,
      handoff,
      gateways,
      eventLog,
      scopes,
    );
    const research = buildResearchWiring(
      researchConfig,
      env,
      policy,
      gateways,
      knowledge,
      handoff,
      scopes,
    );
    // B5: the phase pipeline is a worker subsystem like research. `phases` generates and freezes the
    // full Phase 1-8 result, `phases-persist` writes it in one transaction.
    const phases =
      phaseConfig === undefined
        ? undefined
        : createPhasePathHandlers(phaseConfig, {
            pool,
            policy,
            ...(options.phase?.fetcher === undefined ? {} : { fetcher: options.phase.fetcher }),
            ...(gateways === undefined ? {} : { model: gateways.coder }),
          });
    const imageBuild =
      imageConfig === undefined || artifactForRun === undefined
        ? undefined
        : imageBuildStageHandlers({
            builder:
              options.image?.builder ??
              new DockerImageBuilder({
                guardRoot: imageConfig.guardRoot,
                dockerfile: imageConfig.dockerfile,
                ...(imageConfig.contextRoot === undefined
                  ? {}
                  : { contextRoot: imageConfig.contextRoot }),
                imageRepo: imageConfig.imageRepo,
                buildNetwork: imageConfig.buildNetwork,
              }),
            workspaceFor: (runId) =>
              join(imageConfig.guardRoot, 'runs', runWorkspaceSegment(runId), 'workspace'),
            artifactsForRun: artifactForRun,
            stages: imageConfig.stages,
          });
    for (const [stage, handler] of [
      ...Object.entries(agentPath ?? {}),
      ...Object.entries(research ?? {}),
      ...Object.entries(phases ?? {}),
      ...Object.entries(imageBuild ?? {}),
    ]) {
      if (Object.hasOwn(handlers, stage)) {
        throw new Error(
          `worker: stage '${stage}' is registered by more than one subsystem or handler module`,
        );
      }
      handlers[stage] = handler;
    }

    // The stage names a repair run may append after the agent path, taken from the handlers this worker
    // actually registered rather than from the config: a name with no handler would fail the repair run.
    const imageBuildStageNames = Object.keys(imageBuild ?? {});
    const deploymentStageNames = Object.keys(deployment?.handlers ?? {});

    // Phase 11: the portfolio decision, from this run's own evidence (status + deployment records).
    // Opt-in like every other stage subsystem (`PORTFOLIO_PATH=1`), so a worker that has not opted in
    // does not advertise a stage it was not configured for.
    if ((env.PORTFOLIO_PATH ?? '').trim() === '1') {
      for (const [stage, handler] of Object.entries(
        portfolioStageHandlers({
          runStatus: (runId) => runs.statusOf(runId),
          ...(deployment === undefined ? {} : { deployments: deployment.deployments }),
          events: eventLog,
          actor: 'system:portfolio',
        }),
      )) {
        if (Object.hasOwn(handlers, stage)) {
          throw new Error(
            `worker: stage '${stage}' is registered by more than one subsystem or handler module`,
          );
        }
        handlers[stage] = handler;
      }
    }

    const executor = new RunExecutor({
      tracer: new Tracer(),
      policy,
      eventLog,
      effects,
      runs,
      handlers,
      alerts: eventLogAlertSink(eventLog),
      // A policy verdict of `require_approval` reaches the operator's inbox and resumes on approval,
      // instead of ending the run unresolved with nothing for a human to decide.
      approvals: handoff,
      // A capability-bearing stage is dispatched through the mesh when `AGENT_MESH=1`; the executor
      // then owns retrieval through the orchestrator (so do not also pass `memory` separately).
      ...(mesh === undefined ? {} : { orchestrator: mesh.orchestrator }),
      // Resolved, never declared: a stage's `trusted` claim is substantiated against the provenance
      // table, so an unsubstantiated claim reads as untrusted and a live-system action is refused
      // (R18–R20). Required on the executor, so the running system cannot omit it.
      resolveProvenance: (provenanceId) => provenance.taintOf(provenanceId),
    });

    // The alert consumer (R26/R40). A producer connection of its own, because a repair task is a new
    // run: it is enqueued on the same queue, under the invariant that the intent row is written first
    // (R55) and the request travels in the payload (ADR 0010).
    const remediationEngine = new BullMqEngine<RunRequest>(redisUrl, queueName);
    cleanups.push(() => remediationEngine.close());
    const repairQueue: RepairQueue = {
      request: (input) => runs.request(input),
      start: (input) => remediationEngine.start(input),
    };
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
              // The exact operation the deployment service reads, raised in the operator's inbox.
              approvals: handoff,
              ...(deployment.provenanceId === undefined
                ? {}
                : { provenanceId: deployment.provenanceId }),
            },
          }),
      ...(agentPath === undefined
        ? {}
        : {
            repair: {
              ...repairQueue,
              // The repair is only reported verified once its run record says `succeeded`; otherwise a
              // queued repair is `unresolved`, which is what a queue honestly is.
              runStatus: (runId: string) => runs.statusOf(runId),
              // Redeploy is appended to the repair run only when both halves are registered on this
              // worker: a patched workspace can be shipped, and an image built from it can be deployed.
              ...(deployment === undefined || imageBuild === undefined
                ? {}
                : {
                    deployment: {
                      buildImage: imageBuildStageNames,
                      deploy: deploymentStageNames,
                    },
                  }),
            },
          }),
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
      // Rule 12 — the daily maintenance sweep. Registered by name so the scheduled job is handled
      // rather than treated as a run with no request, and scheduled below.
      [MAINTENANCE_JOB]: () =>
        runScheduledMaintenance({ pool, eventLog, governor: knowledge }).then(() => undefined),
    };

    // Retry attempts and backoff are applied by the producer when it adds the job; the consumer does
    // not need the queue retry policy, so it is not read here.
    const worker = createWorker<RunRequest>(
      redisUrl,
      buildProcessor(executor, namedJobs, { beforeRun: () => liveSwitches.refresh() }),
      {
        queueName,
      },
    );
    cleanups.push(() => worker.close());
    // Runs before the worker's close (cleanups run newest first): a job waiting on an approval would
    // otherwise hold the shutdown for the whole approval window.
    cleanups.push(() => {
      handoff.close();
      return Promise.resolve();
    });

    // Register the sweeps, then let them run on the queue like any other job: a reconciler that nothing
    // schedules is the same gap this was meant to close.
    await scheduleReconciliation(redisUrl, queueName);
    if (deployment !== undefined) {
      await scheduleDeploymentReconciliation(redisUrl, queueName);
    }
    await scheduleRemediation(redisUrl, queueName);
    await scheduleMaintenance(redisUrl, queueName);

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
  scopes: EventLogScopes,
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
    // An adaptive run's outcome record goes on the same log, so the outcome analysis has production runs too.
    outcomes: eventLog,
    // And so do the plan stage's human decisions, which the console's Plan tab reads back.
    events: eventLog,
    scopes,
  });
}

/**
 * The research path's five stages (scope/discover/collect/normalize/score), when `RESEARCH_PATH=1`. It
 * reads the web through the polite, guarded fetcher, finds its own sources through the guarded search
 * transport, and extracts through the worker's coder gateway — the same route, and the same cost
 * ceiling, as the agent path.
 */
function buildResearchWiring(
  config: ResearchWorkerConfig | undefined,
  env: NodeJS.ProcessEnv,
  policy: ReturnType<typeof loadPolicyEngine>,
  gateways: WorkerModelGateways | undefined,
  knowledge: MemoryGovernor,
  approvals: DurableApprovalHandoff,
  scopes: EventLogScopes,
): Record<string, StageHandler> | undefined {
  // `RESEARCH_ENABLED=0` is the no-research arm at the worker's own boundary: the research handlers are
  // not registered at all. The run builder (`productStages(..., { research: false })`) never schedules a
  // research stage in that arm, so nothing needs to be refused mid-run.
  if (config === undefined || gateways === undefined || config.enabled === false) {
    return undefined;
  }
  return createResearchHandlers(config, {
    fetcher: new PoliteFetcher(new HttpSourceFetcher()),
    // The gateway routes the tier it was built for; extraction asks for its own, so it is pinned here.
    model: { complete: (request) => gateways.coder.complete({ ...request, tier: gateways.tier }) },
    ...(env.RESEARCH_MODEL_AXES === '1'
      ? { axisDeriver: modelSignalAxisDeriver(gateways.coder) }
      : {}),
    policy,
    // Ranked problems are recorded as unverified discoveries with their sources (Phase 4).
    knowledge,
    // A scope drafted from the research waits in the same durable inbox as every other approval.
    approvals,
    scopes,
    // The discovery record and the report, kept beside the run so a redelivered `collect` reads what
    // `discover` froze instead of searching again — and so the Sources tab has something to show.
    ...(config.artifactsRoot === null
      ? {}
      : { artifacts: new ResearchArtifactStore(config.artifactsRoot) }),
    // Search reaches the fixed provider endpoints through the same guard the source fetcher uses.
    searchTransport: new HttpSearchTransport({ allowedHosts: SEARCH_PROVIDER_HOSTS_ALL }),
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
  artifactsForRun?: (runId: string) => FileArtifactStore,
): DeploymentWiring | undefined {
  if (config === undefined) {
    return undefined;
  }

  const provider = createDeploymentProvider(config);
  const deployments = new PostgresDeploymentStore(pool);
  const allowed = readEnvironments(env.DEPLOYMENT_ENVIRONMENTS);
  const stages = readList(env.DEPLOYMENT_STAGES);
  const operateStages = readList(env.DEPLOYMENT_OPERATE_STAGES);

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
    // Where a release that did not verify is announced. Without this sink a `deployment.outcome` alert
    // is never raised, so the remediation loop's rollback rule is unreachable in production: the loop
    // would only ever see `span.error`. The alert is appended to the same hash-chained log the loop
    // reads, so the handoff from Deploy/Operate to Improve is real rather than designed.
    alerts: eventLogAlertSink(eventLog),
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
    handlers: {
      ...deploymentStageHandlers(deps, {
        stages: stages.length === 0 ? ['deploy'] : stages,
        actor: config.actor,
        ...(config.provenanceId === undefined ? {} : { provenanceId: config.provenanceId }),
        ...(artifactsForRun === undefined ? {} : { artifactsForRun }),
        service,
        approvals: handoff,
      }),
      // The Operate stage: probe the release the deploy stage shipped, and raise the same
      // `deployment.outcome` alert the remediation loop reads. Without it a verified deploy is never
      // watched, and the loop's rollback rule is unreachable from a healthy-looking release that later
      // fails. `DEPLOYMENT_OPERATE_STAGES` names the key(s); default `operate`.
      ...operateStageHandlers({
        deployments,
        provider,
        alerts: eventLogAlertSink(eventLog),
        events: eventLog,
        actor: config.actor,
        ...(operateStages.length === 0 ? {} : { stages: operateStages }),
      }),
    },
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

/**
 * A worker that can execute nothing is misconfigured, and a silent empty registry turns every run into
 * a failed stage (audit F8, M40) — so it is refused before boot. Handler modules are one source of
 * stages; the agent path, the research path and deployment are the others, and any one is enough.
 */
export function assertWorkerHasStages(
  env: NodeJS.ProcessEnv,
  handlers: Record<string, StageHandler>,
): void {
  if (
    Object.keys(handlers).length > 0 ||
    loadAgentPathWorkerConfig(env) !== undefined ||
    loadResearchConfig(env)?.enabled === true ||
    loadMeshConfigIfConfigured(env) !== undefined ||
    loadPhasePathConfig(env) !== undefined ||
    loadImageBuildConfigIfConfigured(env) !== undefined ||
    loadDeploymentConfigIfConfigured(env) !== undefined
  ) {
    return;
  }
  throw new Error(
    'worker: no stage handlers — configure at least one of AGENT_PATH_ROOT (the agent path), ' +
      'RESEARCH_PATH=1 (research), AGENT_MESH=1 (the agentic mesh), PHASE_PATH=1 (phases 1-8), ' +
      'IMAGE_BUILD_ROOT (image build), DEPLOYMENT_PROVIDER (deployment) or WORKER_HANDLERS ' +
      '(handler modules)',
  );
}

async function main(): Promise<void> {
  const handlers = await loadStageHandlers(process.env.WORKER_HANDLERS);
  assertWorkerHasStages(process.env, handlers);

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
}

if (isInvokedDirectly()) {
  main().catch((error: unknown) => {
    console.error(`worker: ${describeError(error)}`);
    // Explicit exit: `process.exitCode = 1` alone does not terminate a process with a live connection.
    process.exit(1);
  });
}
