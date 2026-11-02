import { afterAll, beforeAll, expect, it } from 'vitest';
import pg from 'pg';
import type { Pool } from 'pg';

import { MIGRATIONS } from './migrations.js';
import {
  EFFECT_WRITE_EPOCH,
  EFFECT_WRITE_EPOCH_SETTING,
  PostgresEffectLedger,
  createPool,
  runMigrations,
} from './index.js';
import { describeDb, databaseUrl, writeAttested } from './test-gate.js';

/**
 * FA-049 residual, at the database.
 *
 * `0019_effect_claim_owner` made `complete`/`release` match `owner_token`, but a build that predates it
 * ignores the column and can finish or delete a claim a token-aware worker owns. Code cannot fence code
 * that does not contain the check, so `0021_stage_effect_epoch_guard` moves the requirement into the
 * table: every INSERT, UPDATE and DELETE must attest the epoch in the session setting
 * `buildasaas.effect_epoch`, which only a build that knows about it sets. What is asserted here is the
 * refusal itself: an unattested writer is rejected, the ledger's own writes pass, and historical rows
 * behave exactly as they did before the guard existed.
 */
const TAG = `epoch-guard-${String(Date.now())}`;

const INSERT =
  'INSERT INTO stage_effect (run_id, stage_key, effect_key, detail) VALUES ($1, $2, $3, $4)';

/** The refusal this migration raises, in the one place the assertions look for it. */
const REFUSED = /stage_effect (INSERT|UPDATE|DELETE) refused/;

describeDb('stage_effect epoch guard <-> postgres integration', () => {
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

  async function rowsFor(runId: string): Promise<number> {
    const counted = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM stage_effect WHERE run_id = $1',
      [runId],
    );
    return Number(counted.rows[0]?.count ?? '0');
  }

  it('refuses an INSERT from a session that does not attest the epoch', async () => {
    const runId = `${TAG}-unattested-insert`;
    await expect(
      pool.query(INSERT, [runId, 'build', 'build', 'a pre-0019 writer taking a claim']),
    ).rejects.toThrow(REFUSED);
    expect(await rowsFor(runId)).toBe(0);
  });

  it('refuses an UPDATE of a historical claim from a session that does not attest the epoch', async () => {
    const runId = `${TAG}-unattested-update`;
    await writeAttested(pool, INSERT, [runId, 'build', 'build', 'pre-0019 claim']);
    await expect(
      pool.query('UPDATE stage_effect SET applied_at = now() WHERE run_id = $1', [runId]),
    ).rejects.toThrow(REFUSED);
    const row = await pool.query<{ applied_at: Date | null; owner_token: string | null }>(
      'SELECT applied_at, owner_token FROM stage_effect WHERE run_id = $1',
      [runId],
    );
    expect(row.rows[0]).toMatchObject({ applied_at: null, owner_token: null });
  });

  it('refuses a DELETE of a historical claim from a session that does not attest the epoch', async () => {
    const runId = `${TAG}-unattested-delete`;
    await writeAttested(pool, INSERT, [runId, 'build', 'build', 'pre-0019 claim']);
    await expect(pool.query('DELETE FROM stage_effect WHERE run_id = $1', [runId])).rejects.toThrow(
      REFUSED,
    );
    expect(await rowsFor(runId)).toBe(1);
  });

  it('refuses a write that attests a different epoch', async () => {
    const runId = `${TAG}-wrong-epoch`;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // The previous boundary's identifier: a build that knows `0019_effect_claim_owner` but not this
      // contract must not be able to write either.
      await client.query('SELECT set_config($1, $2, true)', [
        EFFECT_WRITE_EPOCH_SETTING,
        '0019_effect_claim_owner',
      ]);
      await expect(
        client.query(INSERT, [runId, 'build', 'build', 'attests the wrong epoch']),
      ).rejects.toThrow(REFUSED);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
    expect(await rowsFor(runId)).toBe(0);
  });

  it('scopes the attestation to its transaction, so a pooled session cannot carry it to the next writer', async () => {
    const runId = `${TAG}-session-scope`;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT set_config($1, $2, true)', [
        EFFECT_WRITE_EPOCH_SETTING,
        EFFECT_WRITE_EPOCH,
      ]);
      await client.query(INSERT, [runId, 'build', 'build', 'attested inside a transaction']);
      await client.query('COMMIT');

      const afterCommit = await client.query<{ value: string | null }>(
        'SELECT current_setting($1, true) AS value',
        [EFFECT_WRITE_EPOCH_SETTING],
      );
      // PostgreSQL resets a custom setting to the empty string when the transaction that set it ends,
      // so what matters is that it is no longer the epoch — the assertion below is the one that counts.
      expect(afterCommit.rows[0]?.value ?? '').toBe('');
      // The same session, after the commit that ended the attestation: still refused. This is what
      // `set_config(..., is_local => true)` buys over `SET`, and why every ledger write takes a
      // transaction instead of setting the value once per connection.
      await expect(
        client.query(INSERT, [`${runId}-second`, 'build', 'build', 'after the attestation ended']),
      ).rejects.toThrow(REFUSED);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  });

  it('writes claim, complete and release through the ledger, and leaks no attestation into the pool', async () => {
    // One connection, so "did the ledger's transaction leave the setting behind?" is a question with a
    // definite answer rather than a coin toss between pool members.
    const single = new pg.Pool({ connectionString: databaseUrl, max: 1 });
    try {
      const only = new PostgresEffectLedger(single);
      const key = { runId: `${TAG}-ledger`, stageKey: 'build', effectKey: 'build' };
      expect(await only.claim(key, 'sandbox_exec', 'owner-a')).toBe('claimed');
      await only.complete(key, 'applied', 'owner-a');
      expect(await only.claim(key, 'sandbox_exec', 'owner-b')).toBe('already-applied');

      const released = { runId: `${TAG}-ledger-release`, stageKey: 'build', effectKey: 'build' };
      expect(await only.claim(released, 'sandbox_exec', 'owner-a')).toBe('claimed');
      await only.release(released, 'owner-a');
      expect(await rowsFor(released.runId)).toBe(0);

      // The ledger released its connection after committing; if the attestation had been set on the
      // session, this statement would succeed and the guard would be off for every later writer here.
      await expect(
        single.query(INSERT, [`${TAG}-after-ledger`, 'build', 'build', 'unattested after the ledger']),
      ).rejects.toThrow(REFUSED);
    } finally {
      await single.end();
    }
  });

  it('leaves historical unowned claims stalled, readable and unwritable to every attempt', async () => {
    const runId = `${TAG}-historical`;
    await writeAttested(pool, INSERT, [runId, 'build', 'build', 'pre-0019 claim']);
    const key = { runId, stageKey: 'build', effectKey: 'build' };

    // The ledger is an attested writer, and it still may not take, finish or drop an old claim: the
    // owner filter from `0019` is what stops that, and the guard did not weaken it.
    expect(await ledger.claim(key, 'retry', 'owner-z')).toBe('stalled');
    await expect(ledger.complete(key, 'retry', 'owner-z')).rejects.toThrow(/claim|owner/i);
    await expect(ledger.release(key, 'owner-z')).rejects.toThrow(/claim|owner/i);

    const row = await pool.query<{ applied_at: Date | null; owner_token: string | null }>(
      'SELECT applied_at, owner_token FROM stage_effect WHERE run_id = $1',
      [runId],
    );
    expect(row.rows[0]).toMatchObject({ applied_at: null, owner_token: null });
  });

  it('re-applies the guard migration without stacking triggers or losing enforcement', async () => {
    const migration = MIGRATIONS.find((entry) => entry.id === EFFECT_WRITE_EPOCH);
    if (migration === undefined) {
      throw new Error(`no migration '${EFFECT_WRITE_EPOCH}' to re-apply`);
    }

    // Twice: the second run has to be a no-op, not an error on a trigger or function that exists.
    await pool.query(migration.sql);
    await pool.query(migration.sql);
    const triggers = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM pg_trigger WHERE tgname = 'stage_effect_epoch_guard' AND NOT tgisinternal",
    );
    expect(Number(triggers.rows[0]?.count)).toBe(1);

    // Still enforced, in both directions, after the re-apply.
    await expect(
      pool.query(INSERT, [`${TAG}-reapplied-refused`, 'build', 'build', 'unattested']),
    ).rejects.toThrow(REFUSED);
    await writeAttested(pool, INSERT, [`${TAG}-reapplied-accepted`, 'build', 'build', 'attested']);

    // And the runner still considers everything applied, so a restart applies nothing again.
    expect(await runMigrations(pool)).toEqual([]);
  });
});
