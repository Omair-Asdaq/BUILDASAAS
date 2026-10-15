import { advisoryLockKey, withAdvisoryLock } from '@buildasaas/memory';
import type { MaintenanceReport, MemoryGovernor } from '@buildasaas/memory';
import { BullMqEngine } from '@buildasaas/workflow';
import type { EventSink } from '@buildasaas/runtime';

export const MAINTENANCE_JOB = 'memory.maintain';
/** The lock name; hashed to an advisory-lock key so only one worker maintains at a time. */
export const MAINTENANCE_LOCK = 'memory.maintenance';
export const DAILY_MS = 24 * 60 * 60 * 1000;

export interface MaintenanceDeps {
  governor: MemoryGovernor;
  eventLog: EventSink;
  actor?: string;
  /** Fixed timestamp for deterministic tests. */
  at?: string;
}

/**
 * Rule 12 — one maintenance pass. The summary is appended to the event log so a scheduled pass is
 * auditable, and the report is returned so a caller can log or assert on it.
 */
export async function runMaintenance(deps: MaintenanceDeps): Promise<MaintenanceReport> {
  const report = await deps.governor.maintain();
  await deps.eventLog.append({
    actor: deps.actor ?? 'system',
    type: 'memory.maintained',
    payload: {
      items: report.items.length,
      dedupedMerged: report.dedupedMerged,
      evidenceMerged: report.evidenceMerged,
      confidenceRaised: report.confidenceRaised,
      markedStale: report.markedStale,
      droppedLowValue: report.droppedLowValue,
      deprecatedRetained: report.deprecatedRetained,
      pruned: report.pruned ?? 0,
    },
    ...(deps.at === undefined ? {} : { at: deps.at }),
  });
  return report;
}

export interface ScheduledMaintenanceDeps extends MaintenanceDeps {
  pool: Parameters<typeof withAdvisoryLock>[0];
}

/**
 * The scheduled entry point. It takes the advisory lock, so two workers cannot maintain
 * concurrently, and **skips** rather than failing when another worker already holds it.
 */
export async function runScheduledMaintenance(
  deps: ScheduledMaintenanceDeps,
): Promise<{ ran: boolean; report?: MaintenanceReport }> {
  const outcome = await withAdvisoryLock(deps.pool, advisoryLockKey(MAINTENANCE_LOCK), () =>
    runMaintenance(deps),
  );
  if (!outcome.ran) {
    return { ran: false };
  }
  return { ran: true, ...(outcome.result === undefined ? {} : { report: outcome.result }) };
}

/**
 * Registers the daily repeatable job. Idempotent on the queue side: BullMQ keys repeatables by
 * name and interval, so re-registering does not create duplicates.
 */
export async function scheduleMaintenance(
  redisUrl: string,
  queueName: string,
  everyMs: number = DAILY_MS,
): Promise<void> {
  // The queue is named, exactly as the other schedulers name theirs: registering on BullMQ's default
  // queue would place the job where the worker never consumes it.
  const engine = new BullMqEngine(redisUrl, queueName);
  try {
    await engine.schedule(MAINTENANCE_JOB, { runId: 'memory-maintenance', name: MAINTENANCE_JOB }, everyMs);
  } finally {
    await engine.close();
  }
}
