import { reconcileRuns } from '@buildasaas/memory';
import type { PostgresRunStore, ReconciliationReport } from '@buildasaas/memory';
import { BullMqEngine } from '@buildasaas/workflow';

export const RECONCILE_JOB = 'runs.reconcile';
/** How long a run may sit unfinished before the sweep reports it for investigation. */
export const RUN_STALE_MS = 10 * 60 * 1000;
/** How often the sweep runs. */
export const RECONCILE_EVERY_MS = 5 * 60 * 1000;
/** Repeated observations for the same run are logged at most once per hour. */
export const RECONCILE_NOTICE_REPEAT_MS = 60 * 60 * 1000;

export interface ReconcileJobDeps {
  runs: PostgresRunStore;
  staleAfterMs?: number;
  now?: () => number;
}

/**
 * Reports stale runs in their event timelines, without treating age as proof that work stopped.
 * Recovery remains manual until a liveness and fencing protocol can substantiate a terminal verdict.
 */
export async function runReconciliation(deps: ReconcileJobDeps): Promise<ReconciliationReport> {
  const staleAfterMs = deps.staleAfterMs ?? RUN_STALE_MS;
  return reconcileRuns({
    runs: deps.runs,
    staleAfterMs,
    ...(deps.now === undefined ? {} : { now: deps.now }),
    onSuspected: async (finding) => {
      await deps.runs.recordReconciliationNotice(finding, staleAfterMs, RECONCILE_NOTICE_REPEAT_MS);
    },
  });
}

/**
 * Registers the sweep on the queue. BullMQ keys repeatables by name and interval, so re-registering
 * on every boot does not create duplicates (ADR 0009).
 */
export async function scheduleReconciliation(
  redisUrl: string,
  queueName: string,
  everyMs: number = RECONCILE_EVERY_MS,
): Promise<void> {
  const engine = new BullMqEngine(redisUrl, queueName);
  try {
    await engine.schedule(RECONCILE_JOB, { runId: 'runs-reconcile', name: RECONCILE_JOB }, everyMs);
  } finally {
    await engine.close();
  }
}
