import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { PostgresEffectLedger, createPool, runMigrations } from './index.js';
import { describeDb, databaseUrl } from './test-gate.js';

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

    expect(await ledger.claim(key, 'sandbox_exec')).toBe('claimed');
    await ledger.complete(key, 'applied');
    expect(await ledger.claim(key, 'sandbox_exec')).toBe('already-applied');
    await ledger.complete(key, 'must not overwrite');
    const result = await pool.query<{ detail: string }>('SELECT detail FROM stage_effect WHERE run_id = $1', [key.runId]);
    expect(result.rows[0]?.detail).toBe('applied');
  });

  it('refuses completion after a claim was released', async () => {
    const key = { runId: `${RUN}-missing`, stageKey: 'build', effectKey: 'build' };
    expect(await ledger.claim(key, 'sandbox_exec')).toBe('claimed');
    await ledger.release(key);
    await expect(ledger.complete(key, 'unrecorded')).rejects.toThrow(/claim is missing/);
  });

  it('reports an incomplete claim as stalled rather than re-applying it', async () => {
    const key = { runId: `${RUN}-stalled`, stageKey: 'build', effectKey: 'build' };

    expect(await ledger.claim(key, 'sandbox_exec')).toBe('claimed');
    expect(await ledger.claim(key, 'sandbox_exec')).toBe('stalled');
  });

  it('allows a re-attempt after a failure released the claim', async () => {
    const key = { runId: `${RUN}-retry`, stageKey: 'build', effectKey: 'build' };

    expect(await ledger.claim(key, 'sandbox_exec')).toBe('claimed');
    await ledger.release(key);
    expect(await ledger.claim(key, 'sandbox_exec')).toBe('claimed');
  });

  it('serializes concurrent claims: exactly one wins', async () => {
    const key = { runId: `${RUN}-race`, stageKey: 'build', effectKey: 'build' };

    const results = await Promise.all(
      Array.from({ length: 5 }, () => ledger.claim(key, 'sandbox_exec')),
    );

    expect(results.filter((result) => result === 'claimed')).toHaveLength(1);
  });
});
