import type { PersistedRunStatus, TerminalRunStatus, UnfinishedRun } from './run-store.js';

/**
 * What the reconciler decided about one run.
 *
 * It never re-runs anything: the point is to reach a truthful, terminal state — `unresolved`, because
 * the system cannot attest to an outcome it never recorded — and to make that state visible. Re-running
 * work is what the effect ledger exists to prevent, not something recovery should attempt.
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
  resolved: ReconciliationFinding[];
}

/** The slice of the run store the reconciler needs, so it can be driven by a fake in tests. */
export interface ReconcilableRunStore {
  listUnfinished(olderThanMs: number): Promise<UnfinishedRun[]>;
  countUnappliedEffects(runId: string): Promise<number>;
  resolve(runId: string, status: TerminalRunStatus, reason: string): Promise<boolean>;
}

export interface ReconcileOptions {
  runs: ReconcilableRunStore;
  /** How long a run may sit unfinished before it counts as lost or dead. */
  staleAfterMs: number;
  now?: () => number;
  /** Called for each run that was resolved — to append an event, raise an alert, or log it. */
  onResolved?: (finding: ReconciliationFinding) => Promise<void>;
}

/**
 * Resolves runs that never reached a terminal state (R56).
 *
 * Two shapes of unfinished run, and they mean different things:
 *  - `pending` — the job was never consumed. The producer recorded the intent and the queue lost it
 *    (R55's detectable half): the effect certainly did not run.
 *  - `running` — the delivery died mid-run. Any effect it claimed but never completed may or may not
 *    have been applied, which is exactly what cannot be inferred and must be surfaced.
 *
 * Both become `unresolved` rather than `failed`: a failure is a claim about the world, and the system
 * has no evidence for it (M39).
 */
export async function reconcileRuns(options: ReconcileOptions): Promise<ReconciliationReport> {
  const now = options.now?.() ?? Date.now();
  const unfinished = await options.runs.listUnfinished(options.staleAfterMs);
  const resolved: ReconciliationFinding[] = [];

  for (const run of unfinished) {
    const unappliedEffects = await options.runs.countUnappliedEffects(run.runId);
    const reason =
      run.status === 'pending'
        ? 'the job was never consumed: recorded as intent, then lost in flight'
        : unappliedEffects > 0
          ? `${unappliedEffects} effect(s) claimed but never completed — whether they were applied is unknown`
          : 'the delivery died before recording an outcome';

    const didResolve = await options.runs.resolve(run.runId, 'unresolved', reason);
    if (!didResolve) {
      continue; // another worker finished or resolved it first
    }

    const finding: ReconciliationFinding = {
      runId: run.runId,
      previousStatus: run.status,
      ageMs: now - Date.parse(run.requestedAt),
      unappliedEffects,
      reason,
    };
    resolved.push(finding);
    await options.onResolved?.(finding);
  }

  return { scanned: unfinished.length, resolved };
}
