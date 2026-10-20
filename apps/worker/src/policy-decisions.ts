import type { DecisionSink } from '@buildasaas/policy';
import type { PolicyDecisionRecord } from '@buildasaas/shared-types';

/**
 * Every policy decision the worker's engine makes, written to the `policy_decision` table (R6, item 9).
 *
 * The engine's sink is synchronous, because a decision must not wait on a database, and the store is
 * not. So decisions are queued in the order they were made and written one at a time behind the
 * engine. A decision made before the pool exists waits for `attach`. The queue is bounded: past the
 * bound the oldest unwritten decision is dropped and counted, never silently. A failed write is
 * reported and counted, not retried, so a store that is down cannot grow the queue for ever.
 * Recording never changes a decision.
 */
export interface DecisionStore {
  record(decision: PolicyDecisionRecord): Promise<void>;
}

/** The most decisions waiting to be written before the oldest is dropped. */
export const MAX_PENDING_DECISIONS = 10_000;

export class PersistedDecisions implements DecisionSink {
  private store: DecisionStore | undefined;
  private readonly pending: PolicyDecisionRecord[] = [];
  private draining: Promise<void> | null = null;
  private dropped = 0;
  private failed = 0;

  constructor(
    private readonly maxPending: number = MAX_PENDING_DECISIONS,
    private readonly report: (line: string) => void = (line) => {
      console.error(line);
    },
  ) {}

  record(decision: PolicyDecisionRecord): void {
    if (this.pending.length >= this.maxPending) {
      this.pending.shift();
      this.dropped += 1;
      if (this.dropped === 1) {
        this.report(
          `policy decisions: more than ${String(this.maxPending)} are waiting to be written; the oldest are being dropped`,
        );
      }
    }
    this.pending.push(decision);
    this.drain();
  }

  attach(store: DecisionStore): void {
    this.store = store;
    this.drain();
  }

  /** Resolves once every decision recorded so far has been written or has failed. */
  async flush(): Promise<void> {
    while (this.draining !== null) {
      await this.draining;
    }
    if (this.dropped > 0 || this.failed > 0) {
      this.report(
        `policy decisions: ${String(this.dropped)} dropped and ${String(this.failed)} failed to write since start`,
      );
    }
  }

  counts(): { pending: number; dropped: number; failed: number } {
    return { pending: this.pending.length, dropped: this.dropped, failed: this.failed };
  }

  private drain(): void {
    const store = this.store;
    if (store === undefined || this.draining !== null) {
      return;
    }
    this.draining = (async () => {
      for (let next = this.pending.shift(); next !== undefined; next = this.pending.shift()) {
        try {
          await store.record(next);
        } catch (error) {
          this.failed += 1;
          this.report(
            `policy decisions: could not write ${next.action} on ${next.resource} (${next.result}): ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    })().finally(() => {
      this.draining = null;
      // A decision recorded while the last write was settling found the drain still running.
      if (this.pending.length > 0) {
        this.drain();
      }
    });
  }
}

/**
 * `POLICY_DECISIONS=persist` writes every decision to `policy_decision`; unset, nothing is written, as
 * before. Any other value is refused at boot rather than guessed.
 */
export function loadPolicyDecisionSink(env: NodeJS.ProcessEnv): PersistedDecisions | undefined {
  const raw = (env.POLICY_DECISIONS ?? '').trim();
  if (raw === '') {
    return undefined;
  }
  if (raw !== 'persist') {
    throw new Error(`POLICY_DECISIONS must be 'persist' or unset (got '${raw}')`);
  }
  return new PersistedDecisions();
}
