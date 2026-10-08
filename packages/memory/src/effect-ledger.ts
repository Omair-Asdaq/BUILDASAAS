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
  async claim(key: EffectKey, detail: string): Promise<ClaimResult> {
    const inserted = await this.pool.query(
      `INSERT INTO stage_effect (run_id, stage_key, effect_key, detail)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (run_id, stage_key, effect_key) DO NOTHING
       RETURNING run_id`,
      [key.runId, key.stageKey, key.effectKey, detail],
    );
    if ((inserted.rowCount ?? 0) > 0) {
      return 'claimed';
    }

    const existing = await this.pool.query<{ applied: boolean }>(
      `SELECT (applied_at IS NOT NULL) AS applied
         FROM stage_effect
        WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3`,
      [key.runId, key.stageKey, key.effectKey],
    );
    return existing.rows[0]?.applied === true ? 'already-applied' : 'stalled';
  }

  /**
   * Marks a claimed effect as applied. The `applied_at IS NULL` predicate makes this a
   * compare-and-swap: the first completion wins and a stale attempt cannot overwrite it.
   */
  async complete(key: EffectKey, detail: string): Promise<void> {
    await this.pool.query(
      `UPDATE stage_effect
          SET applied_at = now(), detail = $4
        WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3 AND applied_at IS NULL`,
      [key.runId, key.stageKey, key.effectKey, detail],
    );
  }

  /**
   * Drops a claim that was **never applied**, so a retry may re-attempt it.
   *
   * The `applied_at IS NULL` predicate is the point of this method. Before it existed, the
   * executor's failure path deleted the record of an effect that had already been applied, so the
   * next delivery claimed it again and applied it a second time (audit F1). An applied effect is now
   * structurally unreleasable.
   */
  async release(key: EffectKey): Promise<void> {
    await this.pool.query(
      `DELETE FROM stage_effect
        WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3 AND applied_at IS NULL`,
      [key.runId, key.stageKey, key.effectKey],
    );
  }
}
