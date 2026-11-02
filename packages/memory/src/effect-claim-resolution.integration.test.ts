import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { MIGRATIONS } from './migrations.js';
import {
  EFFECT_WRITE_EPOCH,
  EFFECT_WRITE_EPOCH_SETTING,
  PostgresEffectLedger,
  PostgresEventLog,
  createPool,
  runMigrations,
} from './index.js';
import { describeDb, databaseUrl, writeAttested } from './test-gate.js';

const TAG = `claim-resolution-${Date.now()}-${randomUUID().slice(0, 8)}`;

const RESOLUTION_MIGRATION = '0023_effect_claim_resolution';

/** The refusal the append-only trigger raises. */
const APPEND_ONLY = /stage_effect_resolution is append-only/;

/** A promise plus the two ways a test needs to know it has settled. */
function tracked<T>(promise: Promise<T>): { promise: Promise<T>; settled: () => boolean } {
  let done = false;
  const wrapped = promise.finally(() => {
    done = true;
  });
  return { promise: wrapped, settled: () => done };
}

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * The operator's resolution of a stalled claim, at the database.
 *
 * This is the one path that may remove an unapplied claim without an owner token, so the properties
 * worth proving are the *refusals*: an applied claim is never deleted, a claim that became applied
 * under the lock is never deleted, the resolution survives the row it was about, and the epoch guard
 * on `stage_effect` is still enforced around the operator's transaction. Every id is namespaced so a
 * sibling gated suite sharing this database is never touched.
 */
describeDb('effect claim resolution <-> postgres integration', () => {
  let pool: Pool;
  let ledger: PostgresEffectLedger;
  let events: PostgresEventLog;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    ledger = new PostgresEffectLedger(pool);
    events = new PostgresEventLog(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  /** The audit events the API writes for a resolution, built exactly as `createApp` builds them. */
  function auditFor(actor: string) {
    return (resolution: {
      result: string;
      runId: string;
      stageKey: string;
      effectKey: string;
      evidence: { reference: string };
    }) => [
      { actor, type: 'effect.claim_resolved', payload: resolution },
      ...(resolution.result === 'rearmed'
        ? [
            {
              actor,
              type: 'effect.claim_rearmed',
              payload: {
                runId: resolution.runId,
                stageKey: resolution.stageKey,
                effectKey: resolution.effectKey,
                evidence: resolution.evidence,
              },
            },
          ]
        : []),
    ];
  }

  async function claimRow(key: { runId: string; stageKey: string; effectKey: string }) {
    const rows = await pool.query<{ applied_at: Date | null; owner_token: string | null }>(
      `SELECT applied_at, owner_token FROM stage_effect
        WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3`,
      [key.runId, key.stageKey, key.effectKey],
    );
    return rows.rows[0];
  }

  async function resolutionRows(key: { runId: string; stageKey: string; effectKey: string }) {
    const rows = await pool.query<{
      outcome: string;
      result: string;
      actor: string;
      evidence: unknown;
    }>(
      `SELECT outcome, result, actor, evidence FROM stage_effect_resolution
        WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3 ORDER BY id`,
      [key.runId, key.stageKey, key.effectKey],
    );
    return rows.rows;
  }

  it('records an applied confirmation, sets applied_at once and never deletes the claim', async () => {
    const key = { runId: `${TAG}-applied`, stageKey: 'code', effectKey: 'write' };
    expect(await ledger.claim(key, 'write', 'owner-a')).toBe('claimed');

    const first = await ledger.resolveClaim(
      key,
      'applied',
      { reference: `PROVIDER-${TAG}` },
      'operator',
      auditFor('operator'),
    );
    expect(first).toMatchObject({ outcome: 'applied', result: 'applied', actor: 'operator' });
    const appliedAt = (await claimRow(key))?.applied_at;
    expect(appliedAt).not.toBeNull();
    // The effect is still owned by the attempt that applied it: a resolution is not a re-own.
    expect((await claimRow(key))?.owner_token).toBe('owner-a');

    // A later delivery sees a completed effect, and the detail of the record is unchanged.
    expect(await ledger.claim(key, 'redelivery', 'owner-b')).toBe('already-applied');

    // A second confirmation is idempotent in effect, and is itself recorded: the row is not rewritten.
    const second = await ledger.resolveClaim(
      key,
      'applied',
      { reference: `PROVIDER-${TAG}`, detail: 'checked twice' },
      'operator',
      auditFor('operator'),
    );
    expect(second).toMatchObject({ outcome: 'applied', result: 'already-applied' });
    expect((await claimRow(key))?.applied_at).toEqual(appliedAt);

    const history = await ledger.listClaimResolutions(key);
    // Newest first, and both attestations are kept rather than the second overwriting the first.
    expect(history.map((entry) => entry.result)).toEqual(['already-applied', 'applied']);
    expect(history[0]?.evidence).toEqual({
      reference: `PROVIDER-${TAG}`,
      detail: 'checked twice',
    });
    expect(history[1]?.evidence).toEqual({ reference: `PROVIDER-${TAG}` });

    const recorded = await events.readByRun(key.runId, 1000);
    expect(recorded.filter((event) => event.type === 'effect.claim_resolved')).toHaveLength(2);
    expect(recorded.filter((event) => event.type === 'effect.claim_rearmed')).toHaveLength(0);
    expect((await events.verify()).valid).toBe(true);
  });

  it('re-arms a stalled claim on a not-applied confirmation, and a new attempt owns the new claim', async () => {
    const key = { runId: `${TAG}-rearmed`, stageKey: 'code', effectKey: 'write' };
    expect(await ledger.claim(key, 'write', 'owner-a')).toBe('claimed');

    const resolution = await ledger.resolveClaim(
      key,
      'not-applied',
      { reference: `RECON-${TAG}`, detail: 'the provider has no record of the request' },
      'operator',
      auditFor('operator'),
    );
    expect(resolution).toMatchObject({ outcome: 'not-applied', result: 'rearmed' });

    // The stalled row is gone; the resolution is not.
    expect(await claimRow(key)).toBeUndefined();
    expect(await resolutionRows(key)).toEqual([
      {
        outcome: 'not-applied',
        result: 'rearmed',
        actor: 'operator',
        evidence: { reference: `RECON-${TAG}`, detail: 'the provider has no record of the request' },
      },
    ]);

    // A new attempt claims it afresh, under its own token.
    expect(await ledger.claim(key, 'retry', 'owner-b')).toBe('claimed');
    expect((await claimRow(key))?.owner_token).toBe('owner-b');

    // The stale owner can neither complete nor release the claim that replaced its own.
    await expect(ledger.complete(key, 'stale', 'owner-a')).rejects.toThrow(/claim|owner/i);
    await expect(ledger.release(key, 'owner-a')).rejects.toThrow(/claim|owner/i);
    expect(await claimRow(key)).toMatchObject({ owner_token: 'owner-b' });

    // The new owner still holds it, so a third delivery is stalled rather than applied.
    expect(await ledger.claim(key, 'third', 'owner-c')).toBe('stalled');
    await ledger.complete(key, 'applied by the new attempt', 'owner-b');
    expect(await ledger.claim(key, 'fourth', 'owner-d')).toBe('already-applied');

    const recorded = await events.readByRun(key.runId, 1000);
    expect(recorded.filter((event) => event.type === 'effect.claim_resolved')).toHaveLength(1);
    const rearmed = recorded.filter((event) => event.type === 'effect.claim_rearmed');
    expect(rearmed).toHaveLength(1);
    expect(rearmed[0]?.payload).toMatchObject({
      runId: key.runId,
      stageKey: 'code',
      effectKey: 'write',
      evidence: { reference: `RECON-${TAG}` },
    });
    expect((await events.verify()).valid).toBe(true);
  });

  it('refuses a missing claim, a missing reference, a missing actor and an unknown outcome', async () => {
    const absent = { runId: `${TAG}-absent`, stageKey: 'code', effectKey: 'write' };
    expect(
      await ledger.resolveClaim(absent, 'applied', { reference: 'OPS-absent' }, 'operator'),
    ).toBeNull();
    expect(await resolutionRows(absent)).toEqual([]);

    const key = { runId: `${TAG}-refusals`, stageKey: 'code', effectKey: 'write' };
    expect(await ledger.claim(key, 'write', 'owner-a')).toBe('claimed');

    // No evidence, no resolution: the ledger is callable from any process, not only through the API.
    await expect(
      ledger.resolveClaim(key, 'applied', { reference: '   ' }, 'operator'),
    ).rejects.toThrow(/must name a reference/);
    await expect(
      ledger.resolveClaim(key, 'not-applied', { reference: '' }, 'operator'),
    ).rejects.toThrow(/must name a reference/);
    await expect(
      ledger.resolveClaim(key, 'applied', { reference: 'OPS-1' }, '  '),
    ).rejects.toThrow(/actor is required/);
    await expect(
      ledger.resolveClaim(key, 'unknown' as unknown as 'applied', { reference: 'OPS-1' }, 'operator'),
    ).rejects.toThrow(/unknown outcome/);

    // Nothing was written by any of them, and the claim is exactly where it was.
    expect(await resolutionRows(key)).toEqual([]);
    expect(await claimRow(key)).toMatchObject({ applied_at: null, owner_token: 'owner-a' });
  });

  it('never re-arms a claim that is already applied, whatever the operator attests', async () => {
    const key = { runId: `${TAG}-applied-refused`, stageKey: 'code', effectKey: 'write' };
    expect(await ledger.claim(key, 'write', 'owner-a')).toBe('claimed');
    await ledger.complete(key, 'applied', 'owner-a');

    const resolution = await ledger.resolveClaim(
      key,
      'not-applied',
      { reference: `WRONG-${TAG}` },
      'operator',
      auditFor('operator'),
    );
    // The attestation is recorded with its actual result — an applied row is evidence the system
    // has, and an operator's contrary word does not delete it.
    expect(resolution).toMatchObject({ outcome: 'not-applied', result: 'already-applied' });
    expect((await claimRow(key))?.applied_at).not.toBeNull();
    expect(await ledger.claim(key, 'probe', 'owner-b')).toBe('already-applied');

    const recorded = await events.readByRun(key.runId, 1000);
    expect(recorded.filter((event) => event.type === 'effect.claim_rearmed')).toHaveLength(0);
  });

  it('does not delete a claim that became applied while the operator was resolving it', async () => {
    const key = { runId: `${TAG}-race-applied`, stageKey: 'code', effectKey: 'write' };
    expect(await ledger.claim(key, 'write', 'owner-a')).toBe('claimed');

    // A completion in progress: it holds the row lock, exactly as `complete` does inside its own
    // transaction. The operator's `not-applied` resolution therefore has to wait.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT set_config($1, $2, true)', [
        EFFECT_WRITE_EPOCH_SETTING,
        EFFECT_WRITE_EPOCH,
      ]);
      await client.query(
        'SELECT 1 FROM stage_effect WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3 FOR UPDATE',
        [key.runId, key.stageKey, key.effectKey],
      );

      const resolution = tracked(
        ledger.resolveClaim(key, 'not-applied', { reference: `RACE-${TAG}` }, 'operator'),
      );
      // The lock is the point: the resolution cannot have decided anything yet.
      await delay(150);
      expect(resolution.settled()).toBe(false);

      // The completion lands first — the effect really did happen.
      await client.query(
        'UPDATE stage_effect SET applied_at = now() WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3',
        [key.runId, key.stageKey, key.effectKey],
      );
      await client.query('COMMIT');

      const decided = await resolution.promise;
      expect(decided).toMatchObject({ outcome: 'not-applied', result: 'already-applied' });
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }

    // The applied row survived, and the attestation was recorded against its actual result.
    const row = await claimRow(key);
    expect(row?.applied_at).not.toBeNull();
    expect(await resolutionRows(key)).toEqual([
      {
        outcome: 'not-applied',
        result: 'already-applied',
        actor: 'operator',
        evidence: { reference: `RACE-${TAG}` },
      },
    ]);
    // No re-arm event: nothing was removed, so nothing may read as re-armed.
    const recorded = await events.readByRun(key.runId, 1000);
    expect(recorded.filter((event) => event.type === 'effect.claim_rearmed')).toHaveLength(0);
  });

  it('wins the same race the other way round: the re-arm deletes, and the completion then fails', async () => {
    const key = { runId: `${TAG}-race-rearmed`, stageKey: 'code', effectKey: 'write' };
    expect(await ledger.claim(key, 'write', 'owner-a')).toBe('claimed');

    const resolution = await ledger.resolveClaim(
      key,
      'not-applied',
      { reference: `RACE2-${TAG}` },
      'operator',
    );
    expect(resolution).toMatchObject({ result: 'rearmed' });

    // Exactly one of the two lands, and it is the one that held the row: the completion has nothing
    // left to update, so it fails rather than inventing an applied record.
    await expect(ledger.complete(key, 'late completion', 'owner-a')).rejects.toThrow(/claim|owner/i);
    expect(await claimRow(key)).toBeUndefined();
    expect((await resolutionRows(key)).map((row) => row.result)).toEqual(['rearmed']);
  });

  it('re-arms a pre-0019 claim that no attempt owns, and the replacement is owned', async () => {
    const key = { runId: `${TAG}-unowned`, stageKey: 'code', effectKey: 'write' };
    // A row written before `0019_effect_claim_owner`: no owner token at all, so no attempt can ever
    // complete or release it. `0021` requires the fixture to attest the epoch; the row stays unowned.
    await writeAttested(
      pool,
      'INSERT INTO stage_effect (run_id, stage_key, effect_key, detail) VALUES ($1, $2, $3, $4)',
      [key.runId, key.stageKey, key.effectKey, 'pre-0019 claim'],
    );
    expect(await ledger.claim(key, 'retry', 'owner-z')).toBe('stalled');
    await expect(ledger.complete(key, 'retry', 'owner-z')).rejects.toThrow(/claim|owner/i);
    await expect(ledger.release(key, 'owner-z')).rejects.toThrow(/claim|owner/i);

    const resolution = await ledger.resolveClaim(
      key,
      'not-applied',
      { reference: `PAGE-${TAG}`, detail: 'operator confirmed the job never ran' },
      'operator',
      auditFor('operator'),
    );
    expect(resolution).toMatchObject({ result: 'rearmed' });
    expect(await claimRow(key)).toBeUndefined();

    // The replacement is a normal, owned claim: nothing inherits the missing token.
    expect(await ledger.claim(key, 'retry', 'owner-new')).toBe('claimed');
    expect((await claimRow(key))?.owner_token).toBe('owner-new');
  });

  it('keeps the epoch guard on stage_effect in force around the operator transaction', async () => {
    const key = { runId: `${TAG}-guard`, stageKey: 'code', effectKey: 'write' };
    expect(await ledger.claim(key, 'write', 'owner-a')).toBe('claimed');

    // The resolution's own transaction attests the epoch, which is what lets its DELETE through.
    expect(
      await ledger.resolveClaim(key, 'not-applied', { reference: 'GUARD-1' }, 'operator'),
    ).toMatchObject({ result: 'rearmed' });

    // And the guard itself is untouched: an unattested writer is still refused, on a fresh row.
    const other = `${TAG}-guard-unattested`;
    await expect(
      pool.query(
        'INSERT INTO stage_effect (run_id, stage_key, effect_key, detail) VALUES ($1, $2, $3, $4)',
        [other, 'code', 'write', 'unattested'],
      ),
    ).rejects.toThrow(/stage_effect INSERT refused/);
    await writeAttested(
      pool,
      'INSERT INTO stage_effect (run_id, stage_key, effect_key, detail) VALUES ($1, $2, $3, $4)',
      [other, 'code', 'write', 'historical'],
    );
    await expect(
      pool.query('DELETE FROM stage_effect WHERE run_id = $1', [other]),
    ).rejects.toThrow(/stage_effect DELETE refused/);
  });

  it('keeps the resolution append-only at the database', async () => {
    const key = { runId: `${TAG}-append-only`, stageKey: 'code', effectKey: 'write' };
    expect(await ledger.claim(key, 'write', 'owner-a')).toBe('claimed');
    await ledger.resolveClaim(key, 'applied', { reference: 'APPEND-1' }, 'operator');

    await expect(
      pool.query('UPDATE stage_effect_resolution SET actor = $1 WHERE run_id = $2', ['someone-else', key.runId]),
    ).rejects.toThrow(APPEND_ONLY);
    await expect(
      pool.query('DELETE FROM stage_effect_resolution WHERE run_id = $1', [key.runId]),
    ).rejects.toThrow(APPEND_ONLY);

    // A second writer adds a row rather than rewriting one, which is the only mutation allowed.
    await ledger.resolveClaim(key, 'applied', { reference: 'APPEND-2' }, 'operator-2');
    expect((await resolutionRows(key)).map((row) => row.actor)).toEqual(['operator', 'operator-2']);
  });

  it('re-applies the migration without stacking triggers, and the runner reports nothing new', async () => {
    const migration = MIGRATIONS.find((entry) => entry.id === RESOLUTION_MIGRATION);
    if (migration === undefined) {
      throw new Error(`no migration '${RESOLUTION_MIGRATION}' to re-apply`);
    }

    // Twice: the second run has to be a no-op, not an error on a table or trigger that exists.
    await pool.query(migration.sql);
    await pool.query(migration.sql);
    const triggers = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM pg_trigger WHERE tgname = 'stage_effect_resolution_no_rewrite' AND NOT tgisinternal",
    );
    expect(Number(triggers.rows[0]?.count)).toBe(1);
    expect(await runMigrations(pool)).toEqual([]);
  });
});
