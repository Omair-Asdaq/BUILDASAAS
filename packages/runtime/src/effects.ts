/**
 * R6/R7: the durable record of which stage effects have been applied, so a redelivered job cannot
 * apply one twice.
 *
 * The ledger is **claim-based**: `claim` is the single serialization point, and a second delivery
 * of the same effect loses the race and is reported as a replay rather than running the body again.
 * A crash between claiming and completing leaves a `stalled` claim. The executor refuses to
 * re-apply it, reports the attempt unresolved and defers a terminal run verdict because the owner
 * may still be active. The claim does not prove whether an external effect occurred, and it does not
 * fence a stale worker. Reconciling a stalled claim is out of scope here; see `docs/SYSTEM-RISKS.md`.
 */
export interface EffectKey {
  runId: string;
  stageKey: string;
  /** Distinguishes several effects of one stage; the executor uses the stage key. */
  effectKey: string;
}

export type ClaimResult = 'claimed' | 'already-applied' | 'stalled';

export interface EffectLedger {
  /** Atomically claim the right to apply this effect. Loses only if it was already claimed. */
  claim(key: EffectKey, detail: string): Promise<ClaimResult>;
  /** Mark a claimed effect as applied. Compare-and-swap: the first completion wins. */
  complete(key: EffectKey, detail: string): Promise<void>;
  /**
   * Release a claim that was **never applied**, so a retry may re-attempt it.
   *
   * It must never remove the record of an applied effect: a lost completion record would otherwise
   * become a duplicate effect on the next delivery (audit F1). Both implementations enforce this.
   */
  release(key: EffectKey): Promise<void>;
}

/** A key that cannot collide across fields: `runId` and `stageKey` may both contain separators. */
export function effectKeyString(key: EffectKey): string {
  return `${key.runId}\u0000${key.stageKey}\u0000${key.effectKey}`;
}

/** In-memory ledger for tests and dry runs. `claim` is synchronous internally, so it cannot race. */
export class InMemoryEffectLedger implements EffectLedger {
  private readonly rows = new Map<string, { applied: boolean; detail: string }>();

  claim(key: EffectKey, detail: string): Promise<ClaimResult> {
    const id = effectKeyString(key);
    const existing = this.rows.get(id);
    if (existing !== undefined) {
      return Promise.resolve(existing.applied ? 'already-applied' : 'stalled');
    }
    this.rows.set(id, { applied: false, detail });
    return Promise.resolve('claimed');
  }

  complete(key: EffectKey, detail: string): Promise<void> {
    const id = effectKeyString(key);
    const existing = this.rows.get(id);
    if (existing === undefined) return Promise.reject(new Error('cannot complete effect: claim is missing'));
    if (existing.applied) {
      // First completion wins; a stale attempt cannot overwrite a completed effect.
      return Promise.resolve();
    }
    this.rows.set(id, { applied: true, detail });
    return Promise.resolve();
  }

  release(key: EffectKey): Promise<void> {
    const id = effectKeyString(key);
    // Only an unapplied claim is releasable — see the interface contract (audit F1).
    if (this.rows.get(id)?.applied !== true) {
      this.rows.delete(id);
    }
    return Promise.resolve();
  }
}
