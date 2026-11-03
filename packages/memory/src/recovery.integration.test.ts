import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';

import {
  PostgresEffectLedger,
  PostgresEventLog,
  PostgresRunStore,
  createPool,
  runMigrations,
} from './index.js';
import type { RecoveryEvidence } from './index.js';
import { describeDb, databaseUrl, writeAttested } from './test-gate.js';

const TAG = `recovery-${Date.now()}-${randomUUID().slice(0, 8)}`;

/**
 * The operator's recovery path against a real database: an unfinished run and the claims it left
 * behind are listed, a hand-set verdict is accepted only with explicit evidence that the work has
 * stopped, and nothing is ever re-applied or re-owned. Every id is namespaced, so sibling gated
 * suites sharing this database are never touched.
 */
describeDb('operator recovery <-> postgres integration', () => {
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

  it('lists a stalled claim with its owner, and a pre-0019 claim as unowned', async () => {
    const owned = `${TAG}-listed-owned`;
    const legacy = `${TAG}-listed-legacy`;
    expect(await ledger.claim({ runId: owned, stageKey: 'code', effectKey: 'write' }, 'write', 'owner-a'))
      .toBe('claimed');
    // A row written before `0019_effect_claim_owner` has no owner token at all. Since
    // `0021_stage_effect_epoch_guard` a fixture has to attest the epoch to write the table at all;
    // the row it writes is still unowned, which is what this suite is about.
    await writeAttested(
      pool,
      'INSERT INTO stage_effect (run_id, stage_key, effect_key, detail) VALUES ($1, $2, $3, $4)',
      [legacy, 'code', 'write', 'pre-0019 claim'],
    );

    const ownedListed = await runs.listStalledEffects(1000, owned);
    const legacyListed = await runs.listStalledEffects(1000, legacy);
    expect(ownedListed.find((effect) => effect.runId === owned)?.ownerToken).toBe('owner-a');
    expect(legacyListed.find((effect) => effect.runId === legacy)?.ownerToken).toBeNull();
    expect(
      [...ownedListed, ...legacyListed].every(
        (effect) => effect.stageKey === 'code' && effect.effectKey === 'write',
      ),
    ).toBe(true);
  });

  it('resolves a stalled run under evidence and leaves every claim exactly as it was', async () => {
    const runId = `${TAG}-resolve`;
    expect(await ledger.claim({ runId, stageKey: 'code', effectKey: 'write' }, 'write', 'owner-a'))
      .toBe('claimed');
    await writeAttested(
      pool,
      'INSERT INTO stage_effect (run_id, stage_key, effect_key, detail) VALUES ($1, $2, $3, $4)',
      [runId, 'test', 'run', 'pre-0019 claim'],
    );
    await runs.request({ runId, kind: 'build', actor: 'operator' });
    await runs.start(runId, 1);

    const resolution = await runs.resolveStalled(
      runId,
      {
        status: 'unresolved',
        reason: 'worker host was destroyed; effect outcome unknown',
        evidence: { workStopped: true, reference: `OPS-${TAG}` },
      },
      (recorded) => ({ actor: 'operator', type: 'run.recovery_resolved', payload: recorded }),
    );

    expect(resolution).toEqual({
      outcome: 'resolved',
      runId,
      status: 'unresolved',
      stalledEffects: 2,
    });
    const record = await runs.get(runId);
    expect(record?.status).toBe('unresolved');
    expect(record?.reason).toContain('effect outcome unknown');

    const claims = await pool.query<{ stage_key: string; owner_token: string | null; applied_at: Date | null }>(
      'SELECT stage_key, owner_token, applied_at FROM stage_effect WHERE run_id = $1 ORDER BY stage_key',
      [runId],
    );
    // Ordered by stage key: `code` was claimed by this attempt, `test` is the pre-0019 row.
    expect(claims.rows.map((row) => row.applied_at)).toEqual([null, null]);
    expect(claims.rows.map((row) => row.owner_token)).toEqual(['owner-a', null]);

    const timeline = await events.readByRun(runId, 1000);
    const resolved = timeline.filter((event) => event.type === 'run.recovery_resolved');
    expect(resolved).toHaveLength(1);
    expect(resolved[0]?.payload).toMatchObject({
      runId,
      status: 'unresolved',
      stalledEffects: 2,
      evidence: { workStopped: true, reference: `OPS-${TAG}` },
    });
    expect((await events.verify()).valid).toBe(true);
  });

  it('refuses a second verdict on a run the operator already resolved', async () => {
    const runId = `${TAG}-twice`;
    await runs.request({ runId, kind: 'build', actor: 'operator' });
    expect(await runs.resolveStalled(runId, {
      status: 'failed',
      reason: 'stopped before any stage ran',
      evidence: { workStopped: true, reference: 'OPS-twice' },
    })).toMatchObject({ outcome: 'resolved' });

    expect(await runs.resolveStalled(runId, {
      status: 'unresolved',
      reason: 'second attempt',
      evidence: { workStopped: true, reference: 'OPS-twice-2' },
    })).toEqual({ outcome: 'already-terminal', status: 'failed' });
  });

  it('records no verdict without the attestation, and changes nothing', async () => {
    const runId = `${TAG}-no-evidence`;
    await runs.request({ runId, kind: 'build', actor: 'operator' });
    await expect(runs.resolveStalled(runId, {
      status: 'unresolved',
      reason: 'assumed dead',
      evidence: { workStopped: false as unknown as true, reference: 'OPS-guess' },
    })).rejects.toThrow(/work has stopped/i);
    expect((await runs.get(runId))?.status).toBe('pending');
  });

  it('drops a pending run\'s retained dispatch payload when the operator resolves it', async () => {
    const runId = `${TAG}-dispatch`;
    const request = { runId, kind: 'build', actor: 'operator', stages: [] };
    await runs.requestNew({
      runId,
      kind: 'build',
      actor: 'operator',
      dispatchRequest: request,
      dispatchOptions: { attempts: 2, backoffMs: 25 },
      dispatchQueue: `${TAG}-queue`,
    });

    expect(await runs.resolveStalled(runId, {
      status: 'failed',
      reason: 'the queue lost this request and it was never executed',
      evidence: { workStopped: true, reference: 'OPS-dispatch' },
    })).toMatchObject({ outcome: 'resolved' });

    const row = await pool.query<{ dispatch_request: unknown; dispatch_options: unknown }>(
      'SELECT dispatch_request, dispatch_options FROM run WHERE id = $1',
      [runId],
    );
    expect(row.rows[0]?.dispatch_request).toBeNull();
    expect(row.rows[0]?.dispatch_options).toBeNull();
    expect(await runs.listPendingDispatches(`${TAG}-queue`)).toEqual([]);
  });

  it('escalates one stalled claim without completing, releasing or re-owning it', async () => {
    const runId = `${TAG}-escalate`;
    const key = { runId, stageKey: 'code', effectKey: 'write' };
    expect(await ledger.claim(key, 'write', 'owner-a')).toBe('claimed');

    const escalation = await runs.escalateStalledClaim(
      key,
      { reason: 'needs the operator to check the provider console', evidence: { workStopped: true, reference: 'OPS-claim' } },
      (recorded) => ({ actor: 'operator', type: 'effect.claim_escalated', payload: recorded }),
    );
    expect(escalation).toEqual({ outcome: 'escalated', ownerToken: 'owner-a' });

    const claim = await pool.query<{ owner_token: string | null; applied_at: Date | null }>(
      'SELECT owner_token, applied_at FROM stage_effect WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3',
      [key.runId, key.stageKey, key.effectKey],
    );
    expect(claim.rows[0]).toMatchObject({ owner_token: 'owner-a', applied_at: null });

    const escalationEvents = (await events.readByRun(runId, 1000))
      .filter((event) => event.type === 'effect.claim_escalated');
    expect(escalationEvents).toHaveLength(1);
    expect(escalationEvents[0]?.payload).toMatchObject({
      runId,
      stageKey: 'code',
      effectKey: 'write',
      ownerToken: 'owner-a',
      evidence: { workStopped: true, reference: 'OPS-claim' },
    });

    // A stale attempt still cannot finish the claim, and a new attempt still cannot take it over.
    await expect(ledger.complete(key, 'stale', 'owner-b')).rejects.toThrow(/claim|owner/i);
    expect(await ledger.claim(key, 'retry', 'owner-c')).toBe('stalled');
  });

  it('answers missing and already-applied claims without inventing a record', async () => {
    const applied = { runId: `${TAG}-applied`, stageKey: 'code', effectKey: 'write' };
    expect(await ledger.claim(applied, 'write', 'owner-a')).toBe('claimed');
    await ledger.complete(applied, 'applied', 'owner-a');

    expect(await runs.escalateStalledClaim(applied, {
      reason: 'checking', evidence: { workStopped: true, reference: 'OPS-applied' },
    })).toEqual({ outcome: 'applied' });
    expect(await runs.escalateStalledClaim(
      { runId: `${TAG}-absent`, stageKey: 'code', effectKey: 'write' },
      { reason: 'checking', evidence: { workStopped: true, reference: 'OPS-absent' } },
    )).toEqual({ outcome: 'missing' });
  });

  it('keeps a historical unowned claim out of every attempt, including after a verdict', async () => {
    const runId = `${TAG}-unowned`;
    await writeAttested(
      pool,
      'INSERT INTO stage_effect (run_id, stage_key, effect_key, detail) VALUES ($1, $2, $3, $4)',
      [runId, 'code', 'write', 'pre-0019 claim'],
    );
    await runs.request({ runId, kind: 'build', actor: 'operator' });
    await runs.start(runId, 1);

    const key = { runId, stageKey: 'code', effectKey: 'write' };
    expect(await ledger.claim(key, 'retry', 'owner-z')).toBe('stalled');
    await expect(ledger.complete(key, 'retry', 'owner-z')).rejects.toThrow(/claim|owner/i);
    await expect(ledger.release(key, 'owner-z')).rejects.toThrow(/claim|owner/i);

    expect(await runs.resolveStalled(runId, {
      status: 'unresolved',
      reason: 'pre-owner-token claim; a human must confirm the effect',
      evidence: { workStopped: true, reference: 'OPS-unowned' } satisfies RecoveryEvidence,
    })).toMatchObject({ outcome: 'resolved', stalledEffects: 1 });

    const claim = await pool.query<{ owner_token: string | null; applied_at: Date | null }>(
      'SELECT owner_token, applied_at FROM stage_effect WHERE run_id = $1',
      [runId],
    );
    expect(claim.rows[0]).toMatchObject({ owner_token: null, applied_at: null });
  });

  it('pages stalled effects oldest first with a stable order', async () => {
    const runId = `${TAG}-paged`;
    for (const stageKey of ['a', 'b', 'c']) {
      expect(await ledger.claim({ runId, stageKey, effectKey: 'write' }, 'write', 'owner-a')).toBe(
        'claimed',
      );
    }

    const first = await runs.listStalledEffects(2, runId, 0);
    const second = await runs.listStalledEffects(2, runId, 2);
    const beyond = await runs.listStalledEffects(2, runId, 99);

    expect(first.map((effect) => effect.stageKey)).toEqual(['a', 'b']);
    expect(second.map((effect) => effect.stageKey)).toEqual(['c']);
    expect(beyond).toEqual([]);
  });
});
