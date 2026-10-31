import type { PersistedRunStatus, UnfinishedRun } from './run-store.js';

/**
 * A stale run observed by the reconciler. Age does not establish whether the job or worker is dead.
 */
export interface ReconciliationFinding {
  runId: string;
  previousStatus: PersistedRunStatus;
  ageMs: number;
  unappliedEffects: number;
  reason: string;
}

export interface ReconciliationReport {
  scanned: number;
  suspected: ReconciliationFinding[];
}

/** The slice of the run store the reconciler needs, so it can be driven by a fake in tests. */
export interface ReconcilableRunStore {
  listUnfinished(olderThanMs: number): Promise<UnfinishedRun[]>;
  countUnappliedEffects(runId: string): Promise<number>;
}

export interface ReconcileOptions {
  runs: ReconcilableRunStore;
  /** How long a run may sit unfinished before it is reported for investigation. */
  staleAfterMs: number;
  now?: () => number;
  /** Called for each observation; a caller can record it without changing the run verdict. */
  onSuspected?: (finding: ReconciliationFinding) => Promise<void>;
}

/**
 * Reports stale runs for investigation without asserting that a queued or running job is dead.
 * A queue lookup alone also races with dispatch and cannot fence a worker that lost its queue lease.
 * Automatic terminalization requires an ownership protocol this implementation does not yet have.
 */
export async function reconcileRuns(options: ReconcileOptions): Promise<ReconciliationReport> {
  const now = options.now?.() ?? Date.now();
  const unfinished = await options.runs.listUnfinished(options.staleAfterMs);
  const suspected: ReconciliationFinding[] = [];

  for (const run of unfinished) {
    const unappliedEffects = await options.runs.countUnappliedEffects(run.runId);
    const reason =
      run.status === 'pending'
        ? 'the run has remained pending past the threshold; it may be queued, dispatching, or lost'
        : unappliedEffects > 0
          ? `${unappliedEffects} effect(s) claimed but not recorded complete — whether they were applied is unknown`
          : 'the run has remained running past the threshold; it may still be active or interrupted';

    const finding: ReconciliationFinding = {
      runId: run.runId,
      previousStatus: run.status,
      ageMs: now - Date.parse(run.requestedAt),
      unappliedEffects,
      reason,
    };
    suspected.push(finding);
    await options.onSuspected?.(finding);
  }

  return { scanned: unfinished.length, suspected };
}
