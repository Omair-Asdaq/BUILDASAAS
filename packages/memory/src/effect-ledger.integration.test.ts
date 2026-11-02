import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { PostgresEffectLedger, createPool, runMigrations } from './index.js';
import { describeDb, databaseUrl, writeAttested } from './test-gate.js';

/**
 * Unique per suite execution. The ledger keys used to be fixed (`run-ledger`, `run-race`, …), which
 * forced a `TRUNCATE stage_effect` in `beforeAll` to make repeat runs deterministic — and that
 * truncate deleted the rows a *sibling* gated suite in another package was asserting on. Unique keys
 * make every assertion self-referential, so the shared table is never mutated.
 */
const RUN = `run-ledger-${Date.now()}`;

/**
 * R6/R7 at the database: the primary key is the serialization point, so concurrent deliveries of one
 * effect cannot both win. The in-memory ledger cannot demonstrate this — only Postgres can.
 */
describeDb('effect ledger <-> postgres integration', () => {
  let pool: Pool;
  let ledger: PostgresEffectLedger;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    ledger = new PostgresEffectLedger(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('claims once, then reports the redelivery as already applied', async () => {
    const key = { runId: `${RUN}-applied`, stageKey: 'build', effectKey: 'build' };

    expect(await ledger.claim(key, 'sandbox_exec', 'owner-a')).toBe('claimed');
    await ledger.complete(key, 'applied', 'owner-a');
    expect(await ledger.claim(key, 'sandbox_exec', 'owner-b')).toBe('already-applied');
    await ledger.complete(key, 'must not overwrite', 'owner-a');
    await ledger.release(key, 'owner-a');
    await expect(ledger.release(key, 'owner-b')).rejects.toThrow(/claim|owner/i);
    const result = await pool.query<{ detail: string }>('SELECT detail FROM stage_effect WHERE run_id = $1', [key.runId]);
    expect(result.rows[0]?.detail).toBe('applied');
  });

  it('refuses completion after a claim was released', async () => {
    const key = { runId: `${RUN}-missing`, stageKey: 'build', effectKey: 'build' };
    expect(await ledger.claim(key, 'sandbox_exec', 'owner-a')).toBe('claimed');
    await ledger.release(key, 'owner-a');
    await expect(ledger.complete(key, 'unrecorded', 'owner-a')).rejects.toThrow(/claim is missing/);
  });

  it('does not let a stale owner complete a later claim', async () => {
    const key = { runId: `${RUN}-stale-complete`, stageKey: 'build', effectKey: 'build' };
    expect(await ledger.claim(key, 'first', 'owner-a')).toBe('claimed');
    await ledger.release(key, 'owner-a');
    expect(await ledger.claim(key, 'second', 'owner-b')).toBe('claimed');
    await expect(ledger.complete(key, 'stale', 'owner-a')).rejects.toThrow(/claim|owner/i);
    expect(await ledger.claim(key, 'third', 'owner-c')).toBe('stalled');
    await ledger.complete(key, 'current', 'owner-b');
  });

  it('does not let a stale owner release a later claim', async () => {
    const key = { runId: `${RUN}-stale-release`, stageKey: 'build', effectKey: 'build' };
    expect(await ledger.claim(key, 'first', 'owner-a')).toBe('claimed');
    await ledger.release(key, 'owner-a');
    expect(await ledger.claim(key, 'second', 'owner-b')).toBe('claimed');
    await expect(ledger.release(key, 'owner-a')).rejects.toThrow(/claim|owner/i);
    expect(await ledger.claim(key, 'third', 'owner-c')).toBe('stalled');
  });

  it('keeps historical unowned claims stalled and preserves applied replays', async () => {
    const pending = { runId: `${RUN}-legacy-pending`, stageKey: 'build', effectKey: 'build' };
    const applied = { runId: `${RUN}-legacy-applied`, stageKey: 'build', effectKey: 'build' };
    // Pre-0019 rows: no `owner_token`, written the way an attested writer has to write since
    // `0021_stage_effect_epoch_guard` (the guard refuses a session that does not attest the epoch).
    await writeAttested(pool, 'INSERT INTO stage_effect (run_id, stage_key, effect_key, detail) VALUES ($1, $2, $3, $4)',
      [pending.runId, pending.stageKey, pending.effectKey, 'legacy pending']);
    await writeAttested(pool, 'INSERT INTO stage_effect (run_id, stage_key, effect_key, detail, applied_at) VALUES ($1, $2, $3, $4, now())',
      [applied.runId, applied.stageKey, applied.effectKey, 'legacy applied']);
    expect(await ledger.claim(pending, 'new', 'owner-a')).toBe('stalled');
    await expect(ledger.complete(pending, 'new', 'owner-a')).rejects.toThrow(/claim|owner/i);
    await expect(ledger.release(pending, 'owner-a')).rejects.toThrow(/claim|owner/i);
    expect(await ledger.claim(applied, 'new', 'owner-a')).toBe('already-applied');
  });

  it('refuses empty claim owners', async () => {
    const key = { runId: `${RUN}-empty-owner`, stageKey: 'build', effectKey: 'build' };
    await expect(ledger.claim(key, 'attempt', '')).rejects.toThrow(/owner is required/);
  });

  it('reports an incomplete claim as stalled rather than re-applying it', async () => {
    const key = { runId: `${RUN}-stalled`, stageKey: 'build', effectKey: 'build' };

    expect(await ledger.claim(key, 'sandbox_exec', 'owner-a')).toBe('claimed');
    expect(await ledger.claim(key, 'sandbox_exec', 'owner-b')).toBe('stalled');
  });

  it('allows a re-attempt after a failure released the claim', async () => {
    const key = { runId: `${RUN}-retry`, stageKey: 'build', effectKey: 'build' };

    expect(await ledger.claim(key, 'sandbox_exec', 'owner-a')).toBe('claimed');
    await ledger.release(key, 'owner-a');
    expect(await ledger.claim(key, 'sandbox_exec', 'owner-b')).toBe('claimed');
  });

  it('serializes concurrent claims: exactly one wins', async () => {
    const key = { runId: `${RUN}-race`, stageKey: 'build', effectKey: 'build' };

    const results = await Promise.all(
      Array.from({ length: 5 }, (_, index) => ledger.claim(key, 'sandbox_exec', `owner-${String(index)}`)),
    );

    expect(results.filter((result) => result === 'claimed')).toHaveLength(1);
  });
});
