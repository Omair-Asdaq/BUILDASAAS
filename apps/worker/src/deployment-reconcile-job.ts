import { reconcileDeployments } from '@buildasaas/deployment';
import type {
  DeploymentProvider,
  DeploymentReconciliationReport,
  ReconcilableDeploymentStore,
} from '@buildasaas/deployment';
import { BullMqEngine } from '@buildasaas/workflow';
import type { EventSink } from '@buildasaas/runtime';

export const DEPLOYMENT_RECONCILE_JOB = 'deployments.reconcile';
/** How long a deployment may sit unfinished before the sweep treats it as abandoned. */
export const DEPLOYMENT_STALE_MS = 10 * 60 * 1000;
/** How often the sweep runs. */
export const DEPLOYMENT_RECONCILE_EVERY_MS = 5 * 60 * 1000;

export interface DeploymentReconcileJobDeps {
  /** The reconciler's slice of the store, so this is drivable by a fake as well as by Postgres. */
  deployments: ReconcilableDeploymentStore;
  provider: Pick<DeploymentProvider, 'observe'>;
  eventLog: EventSink;
  staleAfterMs?: number;
  now?: () => number;
}

/**
 * The deployment half of R56's lesson: an externally effectful operation that dies mid-flight leaves an
 * outcome nobody recorded, so something has to go and ask.
 *
 * It resolves *state*, never work. It does not re-deploy, because re-deploying is exactly what the
 * deployment record exists to prevent; it asks the provider what is actually there and writes down the
 * answer. Each resolution is appended to the event log, so the sweep's verdict is durable evidence.
 */
export async function runDeploymentReconciliation(
  deps: DeploymentReconcileJobDeps,
): Promise<DeploymentReconciliationReport> {
  return reconcileDeployments({
    store: deps.deployments,
    provider: deps.provider,
    staleAfterMs: deps.staleAfterMs ?? DEPLOYMENT_STALE_MS,
    ...(deps.now === undefined ? {} : { now: deps.now }),
    onResolved: async (finding) => {
      await deps.eventLog.append({
        actor: 'system',
        type: 'deployment.reconciled',
        payload: { ...finding },
      });
    },
  });
}

/**
 * Registers the sweep on the queue. BullMQ keys repeatables by name and interval, so re-registering on
 * every boot does not create duplicates (ADR 0009).
 */
export async function scheduleDeploymentReconciliation(
  redisUrl: string,
  queueName: string,
  everyMs: number = DEPLOYMENT_RECONCILE_EVERY_MS,
): Promise<void> {
  const engine = new BullMqEngine(redisUrl, queueName);
  try {
    await engine.schedule(
      DEPLOYMENT_RECONCILE_JOB,
      { runId: 'deployments-reconcile', name: DEPLOYMENT_RECONCILE_JOB },
      everyMs,
    );
  } finally {
    await engine.close();
  }
}
