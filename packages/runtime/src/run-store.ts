/**
 * The run record, as the executor sees it.
 *
 * Structural, like `EventSink` and `EffectLedger`: `PostgresRunStore` in `@buildasaas/memory`
 * satisfies it without this package depending on a database.
 */

/**
 * A run's verdict. `unresolved` is not a failure — it means the run did not reach a terminal state
 * the system can attest to, because an effect's outcome is unknown or a delivery never finished
 * (audit F2). `canceled` is a verdict about intent: an operator asked the run to stop. It is never a
 * claim that an effect was rolled back, and it releases no claim.
 */
export type RunVerdict = 'succeeded' | 'failed' | 'unresolved' | 'canceled';

export interface RunStore {
  /** Marks the run executing; rejects when the run cannot be started. */
  start(runId: string, attempt?: number): Promise<void>;
  /** Records the verdict or rejects when another verdict already won. */
  finish(runId: string, status: RunVerdict, reason?: string): Promise<void>;
  /**
   * Whether a cancellation has been asked for. **Required**, not optional: the boundary that reads
   * the intent is the only thing that makes the cancellation path real, so there is no configuration
   * in which it is absent. `false` for a run that has no record.
   */
  cancelRequested(runId: string): Promise<boolean>;
}

/**
 * `pending` and `running` are states, not verdicts, which is why they are not part of `RunVerdict`.
 * `pending` is the state a producer records before any worker starts the run, and it is the state in
 * which a cancellation can arrive before anything has been claimed.
 */
export type InMemoryRunStatus = 'pending' | 'running' | RunVerdict;

export interface InMemoryRun {
  status: InMemoryRunStatus;
  attempt?: number;
  reason?: string;
  /** Set when a cancellation was asked for; the executor's boundary check reads it. */
  cancelRequestedAt?: string;
  cancelRequestedBy?: string;
  cancelReason?: string;
}

/**
 * The intent to cancel, as the in-memory store holds it. Spelled out so a test can state the actor
 * and reason it is asserting on rather than reaching into the map's field names.
 */
export interface InMemoryCancelRequest {
  actor: string;
  reason?: string;
}

/** In-memory run store for tests and dry runs. Mirrors the Postgres store's guarded transitions. */
export class InMemoryRunStore implements RunStore {
  readonly runs = new Map<string, InMemoryRun>();

  private isTerminal(status: InMemoryRunStatus | undefined): boolean {
    return (
      status === 'succeeded' ||
      status === 'failed' ||
      status === 'unresolved' ||
      status === 'canceled'
    );
  }

  start(runId: string, attempt?: number): Promise<void> {
    const existing = this.runs.get(runId);
    if (this.isTerminal(existing?.status)) {
      return Promise.reject(new Error(`cannot start run '${runId}': already terminal`));
    }
    this.runs.set(runId, {
      status: 'running',
      ...(attempt === undefined ? {} : { attempt }),
      ...(existing?.reason === undefined ? {} : { reason: existing.reason }),
      // The intent survives a start: it is a fact about the run, not about one delivery.
      ...(existing?.cancelRequestedAt === undefined
        ? {}
        : { cancelRequestedAt: existing.cancelRequestedAt }),
      ...(existing?.cancelRequestedBy === undefined
        ? {}
        : { cancelRequestedBy: existing.cancelRequestedBy }),
      ...(existing?.cancelReason === undefined ? {} : { cancelReason: existing.cancelReason }),
    });
    return Promise.resolve();
  }

  finish(runId: string, status: RunVerdict, reason?: string): Promise<void> {
    const existing = this.runs.get(runId);
    if (existing === undefined || this.isTerminal(existing.status)) {
      return Promise.reject(new Error(`cannot finish run '${runId}': missing or already terminal`));
    }
    this.runs.set(runId, {
      status,
      ...(existing?.attempt === undefined ? {} : { attempt: existing.attempt }),
      ...(reason === undefined ? {} : { reason }),
      ...(existing?.cancelRequestedAt === undefined
        ? {}
        : { cancelRequestedAt: existing.cancelRequestedAt }),
      ...(existing?.cancelRequestedBy === undefined
        ? {}
        : { cancelRequestedBy: existing.cancelRequestedBy }),
      ...(existing?.cancelReason === undefined ? {} : { cancelReason: existing.cancelReason }),
    });
    return Promise.resolve();
  }

  /**
   * Records the intent to cancel, with the same rules as the Postgres store: idempotent, refused for
   * a terminal run, and no claim touched. A run with no record is created as a `pending` one only by
   * `start`; here the intent needs a run to attach to, so an absent run is refused.
   */
  requestCancel(runId: string, input: InMemoryCancelRequest): Promise<'requested' | 'already-requested'> {
    const existing = this.runs.get(runId);
    if (input.actor.trim() === '') {
      return Promise.reject(new Error('cancel: an actor is required'));
    }
    if (existing === undefined) {
      return Promise.reject(new Error(`cannot cancel run '${runId}': missing`));
    }
    if (this.isTerminal(existing.status)) {
      return Promise.reject(new Error(`cannot cancel run '${runId}': already terminal`));
    }
    if (existing.cancelRequestedAt !== undefined) {
      return Promise.resolve('already-requested');
    }
    this.runs.set(runId, {
      ...existing,
      cancelRequestedAt: new Date().toISOString(),
      cancelRequestedBy: input.actor,
      ...(input.reason === undefined || input.reason.trim() === ''
        ? {}
        : { cancelReason: input.reason.trim() }),
    });
    return Promise.resolve('requested');
  }

  cancelRequested(runId: string): Promise<boolean> {
    return Promise.resolve(this.runs.get(runId)?.cancelRequestedAt !== undefined);
  }
}
