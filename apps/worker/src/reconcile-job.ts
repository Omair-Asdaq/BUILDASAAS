import { reconcileRuns } from '@buildasaas/memory';
import type { PostgresRunStore, ReconciliationReport } from '@buildasaas/memory';
import { BullMqEngine } from '@buildasaas/workflow';
import type { EventSink } from '@buildasaas/runtime';

export const RECONCILE_JOB = 'runs.reconcile';
/** How long a run may sit unfinished before the sweep treats it as lost or dead. */
export const RUN_STALE_MS = 10 * 60 * 1000;
/** How often the sweep runs. */
export const RECONCILE_EVERY_MS = 5 * 60 * 1000;

export interface ReconcileJobDeps {
  runs: PostgresRunStore;
  eventLog: EventSink;
  staleAfterMs?: number;
  now?: () => number;
}

/**
 * The component R56 was missing. It resolves runs that never reached a terminal outcome — a job lost
 * before it was consumed, or a delivery that died mid-run — and records why.
 *
 * It resolves *state*, never work: it does not re-run a stage, because re-running is exactly what the
 * effect ledger exists to prevent. Each resolved run is appended to the event log, so the sweep's
 * verdict is durable evidence rather than a log line.
 */
export async function runReconciliation(deps: ReconcileJobDeps): Promise<ReconciliationReport> {
  return reconcileRuns({
    runs: deps.runs,
    staleAfterMs: deps.staleAfterMs ?? RUN_STALE_MS,
    ...(deps.now === undefined ? {} : { now: deps.now }),
    onResolved: async (finding) => {
      await deps.eventLog.append({ actor: 'system', type: 'run.reconciled', payload: { ...finding } });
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
