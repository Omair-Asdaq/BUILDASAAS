import { advisoryLockKey, withAdvisoryLock } from '@buildasaas/memory';
import type {
  MemoryGovernor,
  PostgresApprovalStore,
  PostgresDeploymentStore,
  PostgresEventLog,
  PostgresKillSwitchStore,
} from '@buildasaas/memory';
import { approvalOperation } from '@buildasaas/deployment';
import type { DeploymentApprovalHandoff, DeploymentService } from '@buildasaas/deployment';
import { runRemediation } from '@buildasaas/operations';
import type {
  ActionInput,
  ActionOutcome,
  KillSwitchReader,
  RemediationAction,
  RemediationDeps,
  RemediationKnowledgeEntry,
  RemediationKnowledgeSink,
  RemediationReport,
  RollbackAction,
  Verification,
} from '@buildasaas/operations';
import { AGENT_PATH_STAGE_SPECS } from '@buildasaas/runtime';
import type { Authorizer, RunRequest, StageSpec } from '@buildasaas/runtime';
import type { RunKind, RunStatus } from '@buildasaas/shared-types';
import { BullMqEngine } from '@buildasaas/workflow';

import { coveringApproval } from './approval-covers.js';

export const REMEDIATION_JOB = 'alerts.remediate';
/** How often the consumer looks for alerts nobody has acted on. */
export const REMEDIATION_EVERY_MS = 5 * 60 * 1000;
/** The lock name; hashed to an advisory-lock key so only one worker remediates at a time. */
export const REMEDIATION_LOCK = 'alerts.remediation';
/** The actor every decision and event is recorded under. */
export const REMEDIATION_ACTOR = 'system:remediation';

/**
 * The repair task's stages: exactly the agent path's four, so a repair run is executed by the same
 * plan -> code -> test -> review machinery (Phase 3) every other build uses. Nothing here reaches
 * beyond what that path already authorizes for itself.
 */
// Derived from the agent path's own specs rather than copied: a repair run must be authorized to do
// exactly what the path registers, and a hand-maintained duplicate silently drifts from that.
export const REMEDIATION_STAGES: readonly StageSpec[] = AGENT_PATH_STAGE_SPECS.map((spec) => ({
  ...spec,
}));

/**
 * Extra stages appended to a repair run so the loop can close `diagnose → patch → re-verify → approved
 * redeploy` rather than stopping at a patched workspace nothing ships. Each is registered by another
 * subsystem and is only appended when that subsystem is actually configured on this worker: a stage
 * with no handler would fail the repair run, which is worse than an honest patch-only repair.
 */
export interface RepairDeploymentStages {
  /** The image-build stage names this worker registers (`IMAGE_BUILD_STAGES`, default `build-image`). */
  buildImage: readonly string[];
  /** The deployment stage names this worker registers (`DEPLOYMENT_STAGES`, default `deploy`). */
  deploy: readonly string[];
}

/** The stages a repair run executes: the agent path, plus redeploy when it is wired. */
export function repairStages(deployment: RepairDeploymentStages | undefined): readonly StageSpec[] {
  if (deployment === undefined) {
    return REMEDIATION_STAGES;
  }
  return [
    ...REMEDIATION_STAGES,
    ...deployment.buildImage.map((key) => ({ key, action: 'write', resource: 'image', retrySafe: false })),
    ...deployment.deploy.map((key) => ({ key, action: 'deploy', resource: 'release', retrySafe: false })),
  ];
}

/** The producer steps a repair run needs: the intent row first (R55), then the immutable request. */
export interface RepairQueue {
  request(input: { runId: string; kind: RunKind; actor: string }): Promise<void>;
  start(input: { runId: string; request: RunRequest }): Promise<void>;
  /** Redeploy wiring, present only when this worker registers both an image build and a deploy stage. */
  deployment?: RepairDeploymentStages;
  /**
   * The repair run's final status, read from the durable run record. Present, a repair is verified only
   * when the run is `succeeded`; absent, a queued repair is reported `unknown` as before — never as a
   * success, because a queue is not a result.
   */
  runStatus?: (runId: string) => Promise<RunStatus | null>;
}

export interface RemediationJobDeps {
  eventLog: PostgresEventLog;
  policy: Authorizer;
  killSwitches: Pick<PostgresKillSwitchStore, 'isEnabled'>;
  approvals?: Pick<PostgresApprovalStore, 'listByRun'>;
  knowledge?: Pick<MemoryGovernor, 'observe'>;
  /**
   * The rollback path, present only when a deployment provider is configured. It carries the service
   * (which authorizes the rollback as `rollback`, with the deployment's own provenance and approval
   * rules) and the store reads that name the release to return from.
   *
   * `provenanceId` is the **deployment principal's** provenance — the same one a `deploy` stage is
   * performed under, and for the same reason: a rollback is a live-system action, so the claim it is
   * authorized from must be substantiated. It is passed as a claim and resolved by the service against
   * the provenance store, so a caller cannot assert its way past the rule.
   */
  rollback?: {
    service: Pick<DeploymentService, 'rollback'>;
    store: Pick<PostgresDeploymentStore, 'listByRun' | 'listByTarget' | 'get'>;
    provenanceId?: string;
    /**
     * The durable approval handoff. A rollback must name `rollback <service> to <environment>` — the
     * exact operation `DeploymentService` reads — and only this port knows the target. Without a
     * handoff a rollback that has no recorded approval is refused, not performed.
     */
    approvals?: DeploymentApprovalHandoff;
  };
  /** The repair path, present only when the agent path is configured. */
  repair?: RepairQueue;
  actor?: string;
}

/**
 * The alert consumer (R26/R40). Alerts have been durable since `eventLogAlertSink` was wired, but
 * nothing read them; this is the job that does, through the same workflow path the reconcilers use.
 *
 * It is deliberately thin: all of the loop's rules live in `@buildasaas/operations` and are unit
 * tested there. This module's only jobs are to supply the real ports and to serialize the run.
 */
export async function runAlertRemediation(deps: RemediationJobDeps): Promise<RemediationReport> {
  return runRemediation(remediationDeps(deps));
}

/**
 * The scheduled entry point. It takes an advisory lock so two workers cannot act on the same alert
 * concurrently — the loop's own handled markers make a redelivery idempotent, but only after the
 * first worker has finished, and two workers starting at once would both see an unhandled alert.
 */
export async function runScheduledRemediation(
  pool: Parameters<typeof withAdvisoryLock>[0],
  deps: RemediationJobDeps,
): Promise<{ ran: boolean; report?: RemediationReport }> {
  const outcome = await withAdvisoryLock(pool, advisoryLockKey(REMEDIATION_LOCK), () =>
    runAlertRemediation(deps),
  );
  if (!outcome.ran) {
    return { ran: false };
  }
  return { ran: true, ...(outcome.result === undefined ? {} : { report: outcome.result }) };
}

/** Registers the repeatable job. BullMQ keys repeatables by name and interval (ADR 0009). */
export async function scheduleRemediation(
  redisUrl: string,
  queueName: string,
  everyMs: number = REMEDIATION_EVERY_MS,
): Promise<void> {
  const engine = new BullMqEngine(redisUrl, queueName);
  try {
    await engine.schedule(
      REMEDIATION_JOB,
      { runId: 'alerts-remediate', name: REMEDIATION_JOB },
      everyMs,
    );
  } finally {
    await engine.close();
  }
}

function remediationDeps(deps: RemediationJobDeps): RemediationDeps {
  const actor = deps.actor ?? REMEDIATION_ACTOR;
  const actions = {
    ...(deps.rollback === undefined
      ? {}
      : { rollback: rollbackAction(deps.rollback, actor, deps.approvals) }),
    ...(deps.repair === undefined ? {} : { repair: repairAction(deps.repair) }),
  };
  return {
    log: deps.eventLog,
    policy: deps.policy,
    actor,
    killSwitches: killSwitchesOf(deps.killSwitches),
    ...(deps.knowledge === undefined ? {} : { knowledge: knowledgeSink(deps.knowledge) }),
    ...(deps.rollback === undefined && deps.repair === undefined
      ? {}
      : { verify: outcomeVerifier(deps.rollback, deps.repair) }),
    ...(Object.keys(actions).length === 0 ? {} : { actions }),
  };
}

function killSwitchesOf(store: Pick<PostgresKillSwitchStore, 'isEnabled'>): KillSwitchReader {
  return {
    isEnabled: (scope, scopeRef) => store.isEnabled(scope, scopeRef),
  };
}

/**
 * The rollback: find the deployment the alert is about, then the last **known-good** release for the
 * same target, obtain the approval the deployment service will read, and ask it to return to that
 * release.
 *
 * Every refusal is a value, not a throw: "there is no known-good release to return to" is a
 * recommendation, and it must not be reported as a failed remediation.
 */
function rollbackAction(
  rollback: NonNullable<RemediationJobDeps['rollback']>,
  actor: string,
  approvalStore?: Pick<PostgresApprovalStore, 'listByRun'>,
): RollbackAction {
  const action = async (input: ActionInput): Promise<ActionOutcome> => {
    const runId = input.alert.runId;
    if (runId === undefined) {
      return {
        status: 'refused',
        detail: 'the alert names no run, so no deployment can be identified',
      };
    }
    const forRun = await rollback.store.listByRun(runId);
    const broken = forRun.find(
      (record) => record.state === 'failed' || record.state === 'unresolved',
    );
    if (broken === undefined) {
      return {
        status: 'refused',
        detail: `no failed or unresolved deployment is recorded for run '${runId}'`,
      };
    }
    const history = await rollback.store.listByTarget(broken.target);
    const known = history.find(
      (record) => record.state === 'succeeded' && record.release.digest !== broken.release.digest,
    );
    if (known === undefined) {
      return {
        status: 'refused',
        detail: `no known-good release is recorded for '${broken.target.service}' in '${broken.target.environment}'`,
        projectId: broken.target.projectId,
      };
    }

    // The service reads exactly this operation. It is derived from the broken deployment's own target —
    // the loop's old `rollback <resource> for alert <rule>` string named an approval nothing raised —
    // and, when none is recorded, a human is asked through the durable inbox.
    const operation = approvalOperation('rollback', broken.target);
    const recorded =
      approvalStore === undefined
        ? { approved: false as const, by: null }
        : coveringApproval(await approvalStore.listByRun(runId), [operation]);
    if (!recorded.approved) {
      const handoff = rollback.approvals;
      if (handoff === undefined) {
        return {
          status: 'refused',
          detail: `a rollback requires the approval '${operation}', and no approval handoff is wired`,
          projectId: broken.target.projectId,
        };
      }
      const raised = await handoff.raise({
        runId,
        stageId: `remediation-rollback-${String(input.attempt)}`,
        gateKey: 'remediation-rollback',
        operations: [operation],
        evidence: [input.alert.message],
      });
      if (raised.record.outcome !== 'approved') {
        return {
          status: 'refused',
          detail:
            raised.record.outcome === 'denied'
              ? `the approval '${operation}' was denied by ${raised.record.actor ?? 'an operator'}`
              : `the approval '${operation}' was not granted (${raised.record.outcome})`,
          projectId: broken.target.projectId,
        };
      }
    }

    const outcome = await rollback.service.rollback({
      actor,
      runId,
      target: broken.target,
      release: known.release,
      rollbackOf: broken.deploymentId,
      // A claim, exactly as `createDeploymentHandler` makes it for a deploy: the service substantiates
      // it against the provenance store, so a missing or untrusted record still makes this a refusal.
      ...(rollback.provenanceId === undefined
        ? {}
        : { trustLabel: 'trusted' as const, provenanceId: rollback.provenanceId }),
    });
    const record = outcome.record;
    const detail = record.reason ?? record.state;
    switch (record.state) {
      case 'rolled_back':
        return {
          status: 'applied',
          detail,
          reference: record.deploymentId,
          projectId: record.target.projectId,
        };
      case 'rejected':
      case 'blocked':
        return {
          status: 'refused',
          detail,
          reference: record.deploymentId,
          projectId: record.target.projectId,
        };
      case 'failed':
        return {
          status: 'failed',
          detail,
          reference: record.deploymentId,
          projectId: record.target.projectId,
        };
      default:
        return {
          status: 'unresolved',
          detail,
          reference: record.deploymentId,
          projectId: record.target.projectId,
        };
    }
  };
  // The rollback re-authorizes itself inside `DeploymentService.rollback` (as `rollback`, a live-system
  // action), so it declares the contract the remediation loop enforces before it will call the port.
  return Object.assign(action, { liveSystemAuthorized: true as const });
}

/**
 * A repair task: a new agent-path run, bounded by the path's own revision limit and sandboxed.
 *
 * The run id is deterministic per alert **and attempt**, so a redelivered job cannot queue the same
 * repair twice (the queue keys jobs by id) while a genuine second attempt still can.
 */
function repairAction(repair: RepairQueue): (input: ActionInput) => Promise<ActionOutcome> {
  return async (input) => {
    const runId = `remediation-${String(input.alert.seq)}-${String(input.attempt)}`;
    const spec = `Repair the failure reported by alert '${input.alert.rule}': ${input.alert.message}`;
    const stages = repairStages(repair.deployment);
    const request: RunRequest = {
      runId,
      actor: input.actor,
      kind: 'build',
      stages: stages.map((stage) => ({ ...stage, params: { spec } })),
    };
    await repair.request({ runId, kind: 'build', actor: input.actor });
    await repair.start({ runId, request });
    return {
      status: 'applied',
      detail:
        repair.deployment === undefined
          ? `repair run '${runId}' queued`
          : `repair run '${runId}' queued; it patches, re-verifies and redeploys when the path passes`,
      reference: runId,
    };
  };
}

/**
 * Verification for a rollback or a repair, from a record each subsystem already keeps: the deployment
 * record for a rollback (`the environment says so` is the verdict), the run record for a repair (a
 * `succeeded` repair run has passed the path's own gates). A record that has not settled is `unknown`,
 * which the loop reports as `unresolved` — never as success. A repair nothing can read is `unknown`,
 * because a queue is not a result.
 */
function outcomeVerifier(
  rollback: RemediationJobDeps['rollback'],
  repair: RepairQueue | undefined,
): (input: { outcome: ActionOutcome; action: RemediationAction }) => Promise<Verification> {
  return async (input) => {
    if (input.action === 'repair-task') {
      // A repair is verified from the durable run record, when this worker can read one: a `succeeded`
      // repair run has been through the agent path's own test/review gates and, when redeploy is
      // configured, the deploy stage's verification too. A repair still queued is `unknown` (never a
      // success); one that finished failed or unresolved is a failed remediation.
      const status = repair?.runStatus;
      const reference = input.outcome.reference;
      if (status === undefined || reference === undefined) {
        return {
          outcome: 'unknown',
          detail: 'the repair run is queued, not finished, and no run record is readable here',
        };
      }
      const settled = await status(reference);
      if (settled === null) {
        return { outcome: 'unknown', detail: `no run record '${reference}' yet` };
      }
      if (settled === 'succeeded') {
        return { outcome: 'verified', detail: `repair run ${reference} succeeded` };
      }
      if (settled === 'failed' || settled === 'unresolved') {
        return { outcome: 'failed', detail: `repair run ${reference} is ${settled}` };
      }
      return { outcome: 'unknown', detail: `repair run ${reference} is ${settled}, not settled` };
    }
    if (input.action !== 'rollback' || rollback === undefined) {
      return {
        outcome: 'unknown',
        detail: 'only the rollback and repair paths can be verified from a record',
      };
    }
    return verifyRollback(rollback, input);
  };
}

function verifyRollback(
  rollback: NonNullable<RemediationJobDeps['rollback']>,
  input: { outcome: ActionOutcome },
): Promise<Verification> {
  const reference = input.outcome.reference;
  if (reference === undefined) {
    return Promise.resolve({
      outcome: 'unknown',
      detail: 'the rollback produced no deployment record to check',
    });
  }
  return rollback.store.get(reference).then((record): Verification => {
    if (record === null) {
      return { outcome: 'unknown', detail: `no deployment record '${reference}'` };
    }
    if (record.state === 'rolled_back') {
      return {
        outcome: 'verified',
        detail: `deployment ${reference} is rolled_back (${record.mechanism ?? 'unknown mechanism'})`,
      };
    }
    if (record.state === 'failed' || record.state === 'rejected') {
      return { outcome: 'failed', detail: `deployment ${reference} is ${record.state}` };
    }
    return {
      outcome: 'unknown',
      detail: `deployment ${reference} is ${record.state}, not settled`,
    };
  });
}

/**
 * Where the loop's verdict becomes knowledge. The evidence is labelled `untrusted` deliberately: the
 * loop has no provenance record for its own audit line, and an unsubstantiated trust is not a grant —
 * the same rule every other boundary here applies to a `trusted` claim.
 */
function knowledgeSink(governor: Pick<MemoryGovernor, 'observe'>): RemediationKnowledgeSink {
  return {
    record: async (entry: RemediationKnowledgeEntry) => {
      const projectId = entry.projectId;
      await governor.observe({
        kind: entry.kind,
        statement: entry.statement,
        topic: entry.topic,
        scope: entry.scope,
        ...(projectId === null ? {} : { projectId }),
        provenance: {
          source: entry.source,
          date: entry.at,
          verificationStatus: 'unverified',
          ...(projectId === null ? {} : { projectId }),
          ...(entry.reference === undefined ? {} : { taskId: entry.reference }),
        },
        ...(entry.confidence === undefined ? {} : { confidence: entry.confidence }),
        tags: ['remediation', entry.action, entry.outcome],
        evidence: [
          {
            kind: 'remediation',
            summary: entry.statement,
            provenance: null,
            trustLabel: 'untrusted',
            observedAt: entry.at,
          },
        ],
        ...(entry.failure === undefined ? {} : { failure: { ...entry.failure, evidence: [] } }),
        at: entry.at,
      });
    },
  };
}
