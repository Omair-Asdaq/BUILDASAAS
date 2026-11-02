import type { Pool, PoolClient } from 'pg';

import { appendChained } from './event-log.js';
import type { AppendEventInput } from './event-log.js';

/**
 * The epoch every `stage_effect` write must attest (migration `0021_stage_effect_epoch_guard`).
 *
 * A build's claim to understand the current claim contract: `owner_token` filtering in
 * `complete`/`release` (`0019_effect_claim_owner`) *and* the attestation the database now requires.
 * A build that predates it writes without setting `buildasaas.effect_epoch`, so
 * `stage_effect_require_epoch` raises instead of letting an old attempt complete or delete a claim a
 * newer one owns (FA-049). The worker's drain check uses this same value as its epoch
 * (`apps/worker/src/drain.ts`), so the boot-time boundary and the database guard cannot drift apart.
 */
export const EFFECT_WRITE_EPOCH = '0021_stage_effect_epoch_guard';

/** The session setting the guard reads; set inside each write's transaction, never on the session. */
export const EFFECT_WRITE_EPOCH_SETTING = 'buildasaas.effect_epoch';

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

/** What an operator attests when resolving a stalled claim. Nothing else is accepted. */
export type ClaimResolutionOutcome = 'applied' | 'not-applied';

/** What the ledger did with an attestation. `not-found` is a return value, not a stored one. */
export type ClaimResolutionEffect = 'applied' | 'already-applied' | 'rearmed';

/**
 * The evidence an operator must give before a claim is resolved.
 *
 * `reference` is where the conclusion came from — a provider console, a reconciliation query, a
 * ticket. `detail` is free text. Neither is verified by the system: the whole point of the path is
 * that the operator established something the ledger cannot (see `docs/DATA-MODEL.md` §2).
 */
export interface ClaimResolutionEvidence {
  reference: string;
  detail?: string;
}

/** One append-only `stage_effect_resolution` row, as stored and read back. */
export interface ClaimResolutionRecord {
  runId: string;
  stageKey: string;
  effectKey: string;
  /** The operator's attestation. */
  outcome: ClaimResolutionOutcome;
  /** What the ledger did with it: set `applied_at`, confirmed it was set, or deleted the claim. */
  result: ClaimResolutionEffect;
  evidence: ClaimResolutionEvidence;
  actor: string;
  at: string;
}

interface ClaimResolutionRow {
  run_id: string;
  stage_key: string;
  effect_key: string;
  outcome: ClaimResolutionOutcome;
  result: ClaimResolutionEffect;
  evidence: ClaimResolutionEvidence;
  actor: string;
  at: Date;
}

function toResolution(row: ClaimResolutionRow): ClaimResolutionRecord {
  return {
    runId: row.run_id,
    stageKey: row.stage_key,
    effectKey: row.effect_key,
    outcome: row.outcome,
    result: row.result,
    evidence: row.evidence,
    actor: row.actor,
    at: row.at.toISOString(),
  };
}

/**
 * Fail closed on the attestation itself: the ledger is callable from any process, so the wire
 * contract is not the only boundary. An `unknown` outcome, a missing actor or evidence with no
 * reference is refused before a row is read, let alone written.
 */
function assertResolutionInput(
  outcome: ClaimResolutionOutcome,
  evidence: ClaimResolutionEvidence,
  actor: string,
): void {
  if (outcome !== 'applied' && outcome !== 'not-applied') {
    throw new Error(`claim resolution: unknown outcome '${String(outcome)}'`);
  }
  if (typeof actor !== 'string' || actor.trim() === '') {
    throw new Error('claim resolution: an actor is required');
  }
  if (evidence === null || typeof evidence !== 'object') {
    throw new Error('claim resolution: evidence is required');
  }
  if (typeof evidence.reference !== 'string' || evidence.reference.trim() === '') {
    throw new Error('claim resolution: evidence must name a reference');
  }
}

export class PostgresEffectLedger {
  constructor(private readonly pool: Pool) {}

  /**
   * Runs one write in a transaction that attests {@link EFFECT_WRITE_EPOCH}.
   *
   * `set_config(..., is_local => true)` is `SET LOCAL`: the value is visible to the trigger for the
   * statements of this transaction and gone at COMMIT. It is deliberately not a plain `SET` — the
   * connection goes back to the pool, and a session-scoped attestation would be inherited by
   * whatever writes on that connection next, silently disabling the guard for other writers.
   */
  private async attestedWrite<T>(body: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT set_config($1, $2, true)', [
        EFFECT_WRITE_EPOCH_SETTING,
        EFFECT_WRITE_EPOCH,
      ]);
      const result = await body(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      // A failed rollback must not mask the cause: swallow only the rollback's own error.
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Claims by inserting the key; the primary key makes the insert the serialization point, so two
   * concurrent deliveries cannot both win. Losing means the effect is already applied (or a previous
   * attempt stalled), and the caller must not run the body.
   */
  async claim(key: EffectKey, detail: string, owner: string): Promise<ClaimResult> {
    if (typeof owner !== 'string' || owner.trim() === '') throw new Error('effect claim owner is required');
    return this.attestedWrite<ClaimResult>(async (client): Promise<ClaimResult> => {
      // One statement, so the "claimed" vs "already-applied"/"stalled" decision is atomic. Previously
      // the INSERT and the follow-up SELECT were separate statements: between them a concurrent delivery
      // could set `applied_at`, so a loser could be classed `stalled` even though the effect had since
      // been applied. `xmax = 0` distinguishes a row this statement inserted from one it updated, and
      // `applied_at IS NOT NULL` is read in the same snapshot.
      const result = await client.query<{ inserted: boolean; applied: boolean }>(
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
    });
  }

  /**
   * Marks a claimed effect as applied. The first completion wins; a missing claim is an error,
   * because a zero-row update cannot establish that the effect was recorded.
   */
  async complete(key: EffectKey, detail: string, owner: string): Promise<void> {
    if (typeof owner !== 'string' || owner.trim() === '') throw new Error('effect claim owner is required');
    const updated = await this.attestedWrite<number>(async (client): Promise<number> => {
      const result = await client.query(
        `UPDATE stage_effect
            SET applied_at = COALESCE(applied_at, now()),
                detail = CASE WHEN applied_at IS NULL THEN $4 ELSE detail END
          WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3 AND owner_token = $5`,
        [key.runId, key.stageKey, key.effectKey, detail, owner],
      );
      return result.rowCount ?? 0;
    });
    if (updated !== 1) throw new Error('cannot complete effect: claim is missing or owned by another attempt');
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
    await this.attestedWrite<void>(async (client): Promise<void> => {
      const result = await client.query(
        `DELETE FROM stage_effect
          WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3 AND owner_token = $4 AND applied_at IS NULL`,
        [key.runId, key.stageKey, key.effectKey, owner],
      );
      if (result.rowCount === 1) return;
      const existing = await client.query<{ applied: boolean }>(
        `SELECT (applied_at IS NOT NULL) AS applied FROM stage_effect
          WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3 AND owner_token = $4`,
        [key.runId, key.stageKey, key.effectKey, owner],
      );
      if (existing.rows[0]?.applied === true) return;
      throw new Error('cannot release effect: claim is missing or owned by another attempt');
    });
  }

  /**
   * Resolves a stalled claim from an operator's explicit, audited attestation.
   *
   * This is the **only** path that may remove an unapplied claim without an owner token, and it is a
   * deliberate override of the at-most-once contract: the ledger cannot tell whether the effect
   * happened, so it accepts the operator's word for it. `applied` records the completion; `not-applied`
   * deletes the claim so a later attempt can take it again (a re-arm). Everything else is refused.
   *
   * The whole decision is one transaction under `SELECT … FOR UPDATE`, which is what makes the
   * concurrent cases consistent: a completion that lands first is seen as `applied_at IS NOT NULL`,
   * and the claim is then **not** deleted, whatever the operator attested. The resolution row is
   * inserted in that same transaction, after the mutation, so it commits with it and outlives the
   * re-armed claim it is about (`stage_effect_resolution`, migration `0023_effect_claim_resolution`).
   *
   * `audit` is written on `client`, i.e. in the same transaction: the mutation and its chain record
   * cannot commit separately.
   */
  async resolveClaim(
    key: EffectKey,
    outcome: ClaimResolutionOutcome,
    evidence: ClaimResolutionEvidence,
    actor: string,
    audit?: (resolution: ClaimResolutionRecord) => AppendEventInput[],
  ): Promise<ClaimResolutionRecord | null> {
    assertResolutionInput(outcome, evidence, actor);
    return this.attestedWrite<ClaimResolutionRecord | null>(
      async (client): Promise<ClaimResolutionRecord | null> => {
        // The row lock is the serialization point: a completion that arrives concurrently either wins
        // (and is then visible here) or waits until this transaction has deleted the row.
        const claim = await client.query<{ applied: boolean }>(
          `SELECT (applied_at IS NOT NULL) AS applied FROM stage_effect
            WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3 FOR UPDATE`,
          [key.runId, key.stageKey, key.effectKey],
        );
        const row = claim.rows[0];
        if (row === undefined) {
          return null;
        }

        let result: ClaimResolutionEffect;
        if (outcome === 'applied') {
          result = row.applied ? 'already-applied' : 'applied';
          if (!row.applied) {
            // `detail` is left alone: it describes the effect, and this write establishes only that
            // the effect happened.
            await client.query(
              `UPDATE stage_effect SET applied_at = now()
                WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3 AND applied_at IS NULL`,
              [key.runId, key.stageKey, key.effectKey],
            );
          }
        } else if (row.applied) {
          // It became applied while the operator was establishing that it had not. The applied record
          // wins: an applied row is never deleted (that is what made F1 repeat an effect).
          result = 'already-applied';
        } else {
          // The `applied_at IS NULL` predicate is repeated in the DELETE rather than trusted from the
          // read: it is the rule this method exists to enforce, and it must hold in the statement
          // that removes the row.
          await client.query(
            `DELETE FROM stage_effect
              WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3 AND applied_at IS NULL`,
            [key.runId, key.stageKey, key.effectKey],
          );
          result = 'rearmed';
        }

        const recorded = await client.query<ClaimResolutionRow>(
          `INSERT INTO stage_effect_resolution
             (run_id, stage_key, effect_key, outcome, result, evidence, actor)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
           RETURNING run_id, stage_key, effect_key, outcome, result, evidence, actor, at`,
          [
            key.runId,
            key.stageKey,
            key.effectKey,
            outcome,
            result,
            JSON.stringify(evidence),
            actor,
          ],
        );
        const inserted = recorded.rows[0];
        if (inserted === undefined) {
          throw new Error('claim resolution: the resolution row was not recorded');
        }
        const resolution = toResolution(inserted);
        if (audit !== undefined) {
          for (const entry of audit(resolution)) {
            await appendChained(client, entry);
          }
        }
        return resolution;
      },
    );
  }

  /**
   * One claim's resolution history, newest first — the read that makes the append-only record usable
   * after the claim row itself has been re-armed and deleted.
   */
  async listClaimResolutions(key: EffectKey, limit = 50): Promise<ClaimResolutionRecord[]> {
    const bounded = Math.min(Math.max(1, Math.trunc(limit)), 500);
    const rows = await this.pool.query<ClaimResolutionRow>(
      `SELECT run_id, stage_key, effect_key, outcome, result, evidence, actor, at
         FROM stage_effect_resolution
        WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3
        ORDER BY at DESC, id DESC LIMIT $4`,
      [key.runId, key.stageKey, key.effectKey, bounded],
    );
    return rows.rows.map(toResolution);
  }
}
