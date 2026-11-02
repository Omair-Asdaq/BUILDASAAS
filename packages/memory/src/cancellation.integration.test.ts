import { randomUUID } from 'node:crypto';

import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

import {
  PostgresEffectLedger,
  PostgresEventLog,
  PostgresRunStore,
  createPool,
  runMigrations,
} from './index.js';
import { describeDb, databaseUrl } from './test-gate.js';

const TAG = `cancel-${Date.now()}-${randomUUID().slice(0, 8)}`;

/**
 * Cancellation against a real database: the intent is durable and idempotent, `canceled` is storable
 * now that `0022_run_cancel` widened the status CHECK, and nothing about a claim changes because a
 * cancellation was asked for. Every id is namespaced, so sibling gated suites sharing this database
 * are never touched.
 */
describeDb('run cancellation <-> postgres integration', () => {
  let pool: Pool;
  let runs: PostgresRunStore;
  let ledger: PostgresEffectLedger;
  let events: PostgresEventLog;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    runs = new PostgresRunStore(pool);
    ledger = new PostgresEffectLedger(pool);
    events = new PostgresEventLog(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('records the intent on the row and its audit event in one transaction', async () => {
    const runId = `${TAG}-intent`;
    await runs.request({ runId, kind: 'build', actor: 'operator' });
    await runs.start(runId, 0);

    const result = await runs.requestCancel(
      runId,
      { actor: 'operator', reason: '  the brief changed  ' },
      (intent) => ({ actor: 'operator', type: 'run.cancel_requested', payload: intent }),
    );

    expect(result.outcome).toBe('requested');
    if (result.outcome !== 'requested') {
      throw new Error(`unexpected outcome: ${result.outcome}`);
    }
    expect(result.intent).toMatchObject({ runId, by: 'operator', reason: 'the brief changed' });
    expect(Number.isNaN(Date.parse(result.intent.requestedAt))).toBe(false);

    const record = await runs.get(runId);
    // A request, not an outcome: the run is still running.
    expect(record?.status).toBe('running');
    expect(record?.cancelRequestedAt).toBe(result.intent.requestedAt);
    expect(await runs.cancelRequested(runId)).toBe(true);

    const timeline = await events.readByRun(runId, 1000);
    const requested = timeline.filter((event) => event.type === 'run.cancel_requested');
    expect(requested).toHaveLength(1);
    expect(requested[0]?.payload).toMatchObject({
      runId,
      by: 'operator',
      reason: 'the brief changed',
      requestedAt: result.intent.requestedAt,
    });
    expect((await events.verify()).valid).toBe(true);
  });

  it('is idempotent, and writes no second event for a second request', async () => {
    const runId = `${TAG}-idempotent`;
    await runs.request({ runId, kind: 'build', actor: 'operator' });
    await runs.start(runId, 0);

    const audit = (intent: { runId: string; requestedAt: string; by: string }) => ({
      actor: 'operator',
      type: 'run.cancel_requested',
      payload: intent,
    });
    const first = await runs.requestCancel(runId, { actor: 'operator', reason: 'stop' }, audit);
    const second = await runs.requestCancel(runId, { actor: 'someone-else', reason: 'again' }, audit);

    expect(first.outcome).toBe('requested');
    expect(second.outcome).toBe('already-requested');
    if (first.outcome !== 'requested' || second.outcome !== 'already-requested') {
      throw new Error('unexpected outcomes');
    }
    // The recorded intent stands: a repeat neither moves its time nor changes who asked.
    expect(second.intent).toEqual(first.intent);
    const requested = (await events.readByRun(runId, 1000)).filter(
      (event) => event.type === 'run.cancel_requested',
    );
    expect(requested).toHaveLength(1);
  });

  it('answers a missing run, and refuses a terminal one, without writing', async () => {
    const missing = `${TAG}-missing`;
    expect(await runs.requestCancel(missing, { actor: 'operator' })).toEqual({ outcome: 'missing' });
    expect(await runs.cancelRequested(missing)).toBe(false);

    const terminal = `${TAG}-terminal`;
    await runs.request({ runId: terminal, kind: 'build', actor: 'operator' });
    await runs.start(terminal, 0);
    await runs.finish(terminal, 'succeeded');

    expect(await runs.requestCancel(terminal, { actor: 'operator', reason: 'too late' })).toEqual({
      outcome: 'already-terminal',
      status: 'succeeded',
    });
    const record = await runs.get(terminal);
    expect(record?.status).toBe('succeeded');
    expect(record?.cancelRequestedAt).toBeNull();
  });

  it('stores a canceled verdict, which the status CHECK now allows, and leaves the worklist', async () => {
    const runId = `${TAG}-verdict`;
    await runs.request({ runId, kind: 'build', actor: 'operator' });
    await runs.start(runId, 0);
    expect(await runs.cancelRequested(runId)).toBe(false);

    // Without migration `0022_run_cancel` this update is refused by the CHECK constraint.
    await runs.finish(runId, 'canceled', 'cancellation was requested before the first stage');

    const record = await runs.get(runId);
    expect(record?.status).toBe('canceled');
    expect(record?.reason).toContain('cancellation was requested');
    expect(record?.finishedAt).not.toBeNull();
    expect(await runs.statusOf(runId)).toBe('canceled');

    // Canceled is terminal: it is not work still waiting for a worker, and a verdict cannot be replaced.
    const unfinished = await runs.listUnfinished(0);
    expect(unfinished.some((run) => run.runId === runId)).toBe(false);
    await expect(runs.finish(runId, 'succeeded')).rejects.toThrow(/already terminal/i);
    expect(
      await runs.requestCancel(runId, { actor: 'operator', reason: 'again' }),
    ).toEqual({ outcome: 'already-terminal', status: 'canceled' });
  });

  it('does not touch, release, complete or re-own a claim when a cancellation is requested', async () => {
    const runId = `${TAG}-claim`;
    const key = { runId, stageKey: 'code', effectKey: 'write' };
    await runs.request({ runId, kind: 'build', actor: 'operator' });
    await runs.start(runId, 0);
    expect(await ledger.claim(key, 'write', 'owner-a')).toBe('claimed');

    expect((await runs.requestCancel(runId, { actor: 'operator', reason: 'stop' })).outcome).toBe(
      'requested',
    );

    const claim = await pool.query<{ owner_token: string | null; applied_at: Date | null }>(
      'SELECT owner_token, applied_at FROM stage_effect WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3',
      [key.runId, key.stageKey, key.effectKey],
    );
    // Exactly as it was: the claim is still owned by the attempt that took it and still unapplied.
    expect(claim.rows[0]).toMatchObject({ owner_token: 'owner-a', applied_at: null });
    // A second attempt cannot take it over because a cancellation was asked for.
    expect(await ledger.claim(key, 'retry', 'owner-b')).toBe('stalled');
    expect(await runs.listStalledEffects(1000, runId)).toEqual(
      expect.arrayContaining([expect.objectContaining({ runId, ownerToken: 'owner-a' })]),
    );
    // The claim the attempt owns can still be completed by that attempt: cancellation does not fence it.
    await ledger.complete(key, 'applied by the owning attempt', 'owner-a');
    const applied = await pool.query<{ applied_at: Date | null }>(
      'SELECT applied_at FROM stage_effect WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3',
      [key.runId, key.stageKey, key.effectKey],
    );
    expect(applied.rows[0]?.applied_at).not.toBeNull();
    // Closed here so this suite leaves no unfinished row for a sibling sweep to reason about.
    await runs.finish(runId, 'canceled', 'the operator stopped the run after this stage settled');
    expect((await runs.get(runId))?.status).toBe('canceled');
  });

  it('keeps an absent reason as NULL rather than inventing one', async () => {
    const runId = `${TAG}-no-reason`;
    await runs.request({ runId, kind: 'build', actor: 'operator' });
    const result = await runs.requestCancel(runId, { actor: 'operator', reason: '   ' });

    expect(result.outcome).toBe('requested');
    if (result.outcome !== 'requested') {
      throw new Error(`unexpected outcome: ${result.outcome}`);
    }
    expect(result.intent.reason).toBeNull();
    const row = await pool.query<{ cancel_reason: string | null; cancel_requested_by: string }>(
      'SELECT cancel_reason, cancel_requested_by FROM run WHERE id = $1',
      [runId],
    );
    expect(row.rows[0]).toEqual({ cancel_reason: null, cancel_requested_by: 'operator' });
  });

  it('refuses a request with no actor, without touching the row', async () => {
    const runId = `${TAG}-no-actor`;
    await runs.request({ runId, kind: 'build', actor: 'operator' });

    await expect(runs.requestCancel(runId, { actor: '  ' })).rejects.toThrow(/actor is required/i);
    expect((await runs.get(runId))?.cancelRequestedAt).toBeNull();
  });
});
