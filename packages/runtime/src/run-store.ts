/**
 * The run record, as the executor sees it.
 *
 * Structural, like `EventSink` and `EffectLedger`: `PostgresRunStore` in `@buildasaas/memory`
 * satisfies it without this package depending on a database.
 */

/**
 * A run's verdict. `unresolved` is not a failure — it means the run did not reach a terminal state
 * the system can attest to, because an effect's outcome is unknown or a delivery never finished
 * (audit F2).
 */
export type RunVerdict = 'succeeded' | 'failed' | 'unresolved';

export interface RunStore {
  /** Marks the run as executing. Guarded, so a redelivery cannot reopen a finished run. */
  start(runId: string, attempt?: number): Promise<void>;
  /** Records the verdict. Guarded the same way: the first one wins. */
  finish(runId: string, status: RunVerdict, reason?: string): Promise<void>;
}

/** `running` is a state, not a verdict, which is why it is not part of `RunVerdict`. */
export type InMemoryRunStatus = 'running' | RunVerdict;

export interface InMemoryRun {
  status: InMemoryRunStatus;
  attempt?: number;
  reason?: string;
}

/** In-memory run store for tests and dry runs. Mirrors the Postgres store's guarded transitions. */
export class InMemoryRunStore implements RunStore {
  readonly runs = new Map<string, InMemoryRun>();

  private isTerminal(status: InMemoryRunStatus | undefined): boolean {
    return status === 'succeeded' || status === 'failed' || status === 'unresolved';
  }

  start(runId: string, attempt?: number): Promise<void> {
    const existing = this.runs.get(runId);
    if (this.isTerminal(existing?.status)) {
      return Promise.resolve(); // a redelivery cannot reopen a finished run
    }
    this.runs.set(runId, {
      status: 'running',
      ...(attempt === undefined ? {} : { attempt }),
      ...(existing?.reason === undefined ? {} : { reason: existing.reason }),
    });
    return Promise.resolve();
  }

  finish(runId: string, status: RunVerdict, reason?: string): Promise<void> {
    const existing = this.runs.get(runId);
    if (this.isTerminal(existing?.status)) {
      return Promise.resolve(); // the first verdict wins, as in the guarded Postgres update
    }
    this.runs.set(runId, {
      status,
      ...(existing?.attempt === undefined ? {} : { attempt: existing.attempt }),
      ...(reason === undefined ? {} : { reason }),
    });
    return Promise.resolve();
  }
}
