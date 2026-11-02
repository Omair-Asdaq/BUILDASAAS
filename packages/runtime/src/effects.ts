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
 *
 * Each attempt claims with its own `owner` token, and `complete`/`release` only touch a row that
 * token still owns. That fences ledger mutations between attempts — an earlier attempt cannot
 * complete or delete a claim a later attempt recreated — but it is **not** external fencing: a
 * worker that already reached a side effect is unaffected, and the token is not a lease. Historical
 * rows written before `owner_token` (migration `0019_effect_claim_owner`) are unowned; they stay
 * stalled and cannot be completed or released by a new attempt.
 */
export interface EffectKey {
  runId: string;
  stageKey: string;
  /** Distinguishes several effects of one stage; the executor uses the stage key. */
  effectKey: string;
}

export type ClaimResult = 'claimed' | 'already-applied' | 'stalled';

/** What an operator attests when resolving a stalled claim. Nothing else is accepted. */
export type ClaimResolutionOutcome = 'applied' | 'not-applied';

/** What a ledger did with an attestation. `not-found` is a return value, not a record. */
export type ClaimResolutionResult = 'applied' | 'already-applied' | 'rearmed';

/** Where an operator's conclusion came from. The system cannot verify either field. */
export interface ClaimResolutionEvidence {
  reference: string;
  detail?: string;
}

/** One appended resolution of one claim (`stage_effect_resolution`), as recorded. */
export interface ClaimResolutionRecord {
  runId: string;
  stageKey: string;
  effectKey: string;
  /** The operator's attestation. */
  outcome: ClaimResolutionOutcome;
  /** What the ledger did with it. */
  result: ClaimResolutionResult;
  evidence: ClaimResolutionEvidence;
  actor: string;
  at: string;
}

export interface EffectLedger {
  /** Atomically claim the right to apply this effect. Loses only if it was already claimed. */
  claim(key: EffectKey, detail: string, owner: string): Promise<ClaimResult>;
  /** Mark a claimed effect as applied. Compare-and-swap: the first completion wins. */
  complete(key: EffectKey, detail: string, owner: string): Promise<void>;
  /**
   * Release a claim that was **never applied**, so a retry may re-attempt it.
   *
   * It must never remove the record of an applied effect: a lost completion record would otherwise
   * become a duplicate effect on the next delivery (audit F1). Both implementations enforce this.
   */
  release(key: EffectKey, owner: string): Promise<void>;
  /**
   * The operator's audited override of the claim's at-most-once rule. Optional because the executor
   * never resolves a claim — only the recovery API does — but every implementation that offers it must
   * keep the same guarantees: one atomic decision, `applied` sets the completion, `not-applied` removes
   * only a claim that is still unapplied, and the resolution is retained.
   */
  resolveClaim?(
    key: EffectKey,
    outcome: ClaimResolutionOutcome,
    evidence: ClaimResolutionEvidence,
    actor: string,
  ): Promise<ClaimResolutionRecord | null>;
  /** One claim's resolution history, newest first. */
  listClaimResolutions?(key: EffectKey, limit?: number): Promise<ClaimResolutionRecord[]>;
}

/** A key that cannot collide across fields: `runId` and `stageKey` may both contain separators. */
export function effectKeyString(key: EffectKey): string {
  return `${key.runId}\u0000${key.stageKey}\u0000${key.effectKey}`;
}

/** In-memory ledger for tests and dry runs. `claim` is synchronous internally, so it cannot race. */
export class InMemoryEffectLedger implements EffectLedger {
  private readonly rows = new Map<string, { applied: boolean; detail: string; owner: string }>();
  private readonly resolutions: { id: string; record: ClaimResolutionRecord }[] = [];

  claim(key: EffectKey, detail: string, owner: string): Promise<ClaimResult> {
    if (typeof owner !== 'string' || owner.trim() === '') return Promise.reject(new Error('effect claim owner is required'));
    const id = effectKeyString(key);
    const existing = this.rows.get(id);
    if (existing !== undefined) {
      return Promise.resolve(existing.applied ? 'already-applied' : 'stalled');
    }
    this.rows.set(id, { applied: false, detail, owner });
    return Promise.resolve('claimed');
  }

  complete(key: EffectKey, detail: string, owner: string): Promise<void> {
    const id = effectKeyString(key);
    const existing = this.rows.get(id);
    if (typeof owner !== 'string' || owner.trim() === '' || existing === undefined || existing.owner !== owner) {
      return Promise.reject(new Error('cannot complete effect: claim is missing or owned by another attempt'));
    }
    if (existing.applied) {
      // First completion wins; a stale attempt cannot overwrite a completed effect.
      return Promise.resolve();
    }
    this.rows.set(id, { applied: true, detail, owner });
    return Promise.resolve();
  }

  release(key: EffectKey, owner: string): Promise<void> {
    const id = effectKeyString(key);
    const existing = this.rows.get(id);
    if (typeof owner !== 'string' || owner.trim() === '' || existing === undefined || existing.owner !== owner) {
      return Promise.reject(new Error('cannot release effect: claim is missing or owned by another attempt'));
    }
    // Only an unapplied claim is releasable — see the interface contract (audit F1).
    if (!existing.applied) {
      this.rows.delete(id);
    }
    return Promise.resolve();
  }

  /**
   * The in-memory counterpart of `PostgresEffectLedger.resolveClaim`, with the same rules: an applied
   * confirmation sets the completion, a `not-applied` confirmation removes the claim only while it is
   * still unapplied, and every accepted resolution is retained. It is synchronous internally, so the
   * concurrent interleave the Postgres suite proves with `FOR UPDATE` cannot occur here; what it pins
   * is the decision table.
   */
  resolveClaim(
    key: EffectKey,
    outcome: ClaimResolutionOutcome,
    evidence: ClaimResolutionEvidence,
    actor: string,
  ): Promise<ClaimResolutionRecord | null> {
    if (outcome !== 'applied' && outcome !== 'not-applied') {
      return Promise.reject(new Error(`claim resolution: unknown outcome '${String(outcome)}'`));
    }
    if (typeof actor !== 'string' || actor.trim() === '') {
      return Promise.reject(new Error('claim resolution: an actor is required'));
    }
    if (evidence === null || typeof evidence !== 'object' || typeof evidence.reference !== 'string' || evidence.reference.trim() === '') {
      return Promise.reject(new Error('claim resolution: evidence must name a reference'));
    }

    const id = effectKeyString(key);
    const existing = this.rows.get(id);
    if (existing === undefined) {
      return Promise.resolve(null);
    }

    let result: ClaimResolutionResult;
    if (outcome === 'applied') {
      result = existing.applied ? 'already-applied' : 'applied';
      if (!existing.applied) {
        this.rows.set(id, { ...existing, applied: true });
      }
    } else if (existing.applied) {
      // An applied claim is never removed, whatever was attested.
      result = 'already-applied';
    } else {
      this.rows.delete(id);
      result = 'rearmed';
    }

    const record: ClaimResolutionRecord = {
      runId: key.runId,
      stageKey: key.stageKey,
      effectKey: key.effectKey,
      outcome,
      result,
      evidence,
      actor,
      at: new Date().toISOString(),
    };
    this.resolutions.push({ id, record });
    return Promise.resolve(record);
  }

  listClaimResolutions(key: EffectKey, limit = 50): Promise<ClaimResolutionRecord[]> {
    const id = effectKeyString(key);
    const matching = this.resolutions.filter((entry) => entry.id === id).map((entry) => entry.record);
    return Promise.resolve(matching.slice(-Math.max(1, Math.trunc(limit))).reverse());
  }
}
