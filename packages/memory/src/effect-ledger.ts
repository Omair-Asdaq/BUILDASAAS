import type { Pool } from 'pg';

/**
 * Postgres-backed effect ledger (R6/R7, migration `0011_stage_effect_ledger`).
 *
 * Satisfies `EffectLedger` in `@buildasaas/runtime` **structurally**, the same way `PostgresEventLog`
 * satisfies `EventSink` — which is why this package needs no dependency on the runtime.
 */
export interface EffectKey {
  runId: string;
  stageKey: string;
  effectKey: string;
}

export type ClaimResult = 'claimed' | 'already-applied' | 'stalled';

export class PostgresEffectLedger {
  constructor(private readonly pool: Pool) {}

  /**
   * Claims by inserting the key; the primary key makes the insert the serialization point, so two
   * concurrent deliveries cannot both win. Losing means the effect is already applied (or a previous
   * attempt stalled), and the caller must not run the body.
   */
  async claim(key: EffectKey, detail: string, owner: string): Promise<ClaimResult> {
    if (typeof owner !== 'string' || owner.trim() === '') throw new Error('effect claim owner is required');
    // One statement, so the "claimed" vs "already-applied"/"stalled" decision is atomic. Previously
    // the INSERT and the follow-up SELECT were separate statements: between them a concurrent delivery
    // could set `applied_at`, so a loser could be classed `stalled` even though the effect had since
    // been applied. `xmax = 0` distinguishes a row this statement inserted from one it updated, and
    // `applied_at IS NOT NULL` is read in the same snapshot.
    const result = await this.pool.query<{ inserted: boolean; applied: boolean }>(
      `INSERT INTO stage_effect (run_id, stage_key, effect_key, detail, owner_token)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (run_id, stage_key, effect_key) DO UPDATE SET detail = stage_effect.detail
       RETURNING (xmax = 0) AS inserted, (applied_at IS NOT NULL) AS applied`,
      [key.runId, key.stageKey, key.effectKey, detail, owner],
    );
    const row = result.rows[0];
    if (row === undefined) {
      return 'stalled';
    }
    if (row.inserted) {
      return 'claimed';
    }
    return row.applied ? 'already-applied' : 'stalled';
  }

  /**
   * Marks a claimed effect as applied. The first completion wins; a missing claim is an error,
   * because a zero-row update cannot establish that the effect was recorded.
   */
  async complete(key: EffectKey, detail: string, owner: string): Promise<void> {
    if (typeof owner !== 'string' || owner.trim() === '') throw new Error('effect claim owner is required');
    const result = await this.pool.query(
      `UPDATE stage_effect
          SET applied_at = COALESCE(applied_at, now()),
              detail = CASE WHEN applied_at IS NULL THEN $4 ELSE detail END
        WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3 AND owner_token = $5`,
      [key.runId, key.stageKey, key.effectKey, detail, owner],
    );
    if (result.rowCount !== 1) throw new Error('cannot complete effect: claim is missing or owned by another attempt');
  }

  /**
   * Drops a claim that was **never applied**, so a retry may re-attempt it.
   *
   * The `applied_at IS NULL` predicate is the point of this method. Before it existed, the
   * executor's failure path deleted the record of an effect that had already been applied, so the
   * next delivery claimed it again and applied it a second time (audit F1). An applied effect is now
   * structurally unreleasable.
   */
  async release(key: EffectKey, owner: string): Promise<void> {
    if (typeof owner !== 'string' || owner.trim() === '') throw new Error('effect claim owner is required');
    const result = await this.pool.query(
      `DELETE FROM stage_effect
        WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3 AND owner_token = $4 AND applied_at IS NULL`,
      [key.runId, key.stageKey, key.effectKey, owner],
    );
    if (result.rowCount === 1) return;
    const existing = await this.pool.query<{ applied: boolean }>(
      `SELECT (applied_at IS NOT NULL) AS applied FROM stage_effect
        WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3 AND owner_token = $4`,
      [key.runId, key.stageKey, key.effectKey, owner],
    );
    if (existing.rows[0]?.applied === true) return;
    throw new Error('cannot release effect: claim is missing or owned by another attempt');
  }
}
