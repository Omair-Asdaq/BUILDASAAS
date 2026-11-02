import { randomUUID } from 'node:crypto';

import {
  PostgresEffectLedger,
  PostgresEventLog,
  PostgresRunStore,
  createPool,
  runMigrations,
} from '@buildasaas/memory';
import { Tracer } from '@buildasaas/observability';
import { PolicyEngine } from '@buildasaas/policy';
import { NO_PROVENANCE, RunExecutor } from '@buildasaas/runtime';
import type { RunRequest, StageHandler } from '@buildasaas/runtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { integrationGate } from './integration.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
const TAG = `cancel-exec-${Date.now()}-${randomUUID().slice(0, 8)}`;

/**
 * The cancellation path end to end against real PostgreSQL: an operator's intent (`requestCancel`,
 * the same write `POST /api/runs/:id/cancel` makes), the executor's boundary check reading that same
 * row through `PostgresRunStore.cancelRequested`, and the verdict the run ends with.
 *
 * Only the stage bodies are fakes. What is proved is the ordering the design rests on: no claim is
 * taken after the intent, a stage already running is never interrupted, no claim is released to
 * produce a verdict, and a stage whose effect is unknown leaves the run unresolved rather than
 * pretending the cancellation undid it.
 */
const gate = integrationGate(['DATABASE_URL']);

describe.skipIf(!gate.enabled)('cancellation <-> postgres', () => {
  let pool!: ReturnType<typeof createPool>;
  let runs!: PostgresRunStore;
  let effects!: PostgresEffectLedger;
  let events!: PostgresEventLog;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    runs = new PostgresRunStore(pool);
    effects = new PostgresEffectLedger(pool);
    events = new PostgresEventLog(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  function stagedRequest(runId: string): RunRequest {
    return {
      runId,
      actor: 'operator',
      kind: 'build',
      stages: [
        { key: 'first', action: 'sandbox_exec', resource: 'repo:x' },
        { key: 'second', action: 'sandbox_exec', resource: 'repo:x' },
      ],
    };
  }

  function executorFor(handlers: Record<string, StageHandler>): RunExecutor {
    return new RunExecutor({
      tracer: new Tracer(),
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      eventLog: events,
      effects,
      runs,
      handlers,
      resolveProvenance: NO_PROVENANCE,
    });
  }

  it('records a queued run canceled, with no body, when the intent predates its dispatch', async () => {
    const runId = `${TAG}-queued`;
    const request = stagedRequest(runId);
    const queue = `${TAG}-queue`;
    // The producer's own write: the intent row and the retained request, before any enqueue.
    expect(
      await runs.requestNew({
        runId,
        kind: 'build',
        actor: 'operator',
        dispatchRequest: request,
        dispatchQueue: queue,
      }),
    ).toBe(true);

    const intent = await runs.requestCancel(runId, { actor: 'operator', reason: 'no longer needed' });
    expect(intent.outcome).toBe('requested');

    // The intent alone does not strand the request: it is still dispatchable, and the *delivery* is
    // what records the verdict. Cancelling from the API must not write a terminal state the attempt
    // has not reached, so the executor's boundary — not the request — is where a queued run stops.
    expect((await runs.listPendingDispatches(queue)).map((entry) => entry.runId)).toEqual([runId]);
    // And a delivery that does arrive runs no stage body, because the boundary reads the intent first.
    let calls = 0;
    const body = (): StageHandler => ({
      run: () => {
        calls += 1;
        return Promise.resolve({ detail: 'ran' });
      },
    });
    const result = await executorFor({ first: body(), second: body() }).execute(request);

    expect(result.status).toBe('canceled');
    expect(result.stages).toEqual([]);
    expect(calls).toBe(0);
    const record = await runs.get(runId);
    expect(record?.status).toBe('canceled');
    expect(record?.reason).toContain('cancellation was requested before this run started');
    expect(record?.startedAt).toBeNull();
    // Canceled is terminal, so the recovery dispatcher can never submit this request again.
    expect(await runs.listPendingDispatches(queue)).toEqual([]);

    const timeline = await events.readByRun(runId, 1000);
    expect(timeline.filter((event) => event.type === 'run.canceled')).toHaveLength(1);
    expect(timeline.filter((event) => event.type === 'run.started')).toHaveLength(0);
    expect((await events.verify()).valid).toBe(true);
    // No claim was taken at any point.
    const claims = await pool.query('SELECT 1 FROM stage_effect WHERE run_id = $1', [runId]);
    expect(claims.rowCount).toBe(0);
  });

  it('lets a running stage settle, then records canceled with its claim completed, not released', async () => {
    const runId = `${TAG}-mid`;
    const request = stagedRequest(runId);
    await runs.request({ runId, kind: 'build', actor: 'operator' });

    let secondRan = false;
    const result = await executorFor({
      first: {
        run: async () => {
          // The operator asks while this stage is in flight; the stage keeps running to its own end.
          await runs.requestCancel(runId, { actor: 'operator', reason: 'stop after this stage' });
          return { detail: 'first wrote its files' };
        },
      },
      second: {
        run: () => {
          secondRan = true;
          return Promise.resolve({ detail: 'second should never run' });
        },
      },
    }).execute(request);

    expect(secondRan).toBe(false);
    expect(result.status).toBe('canceled');
    expect(result.stages.map((stage) => stage.status)).toEqual(['succeeded']);

    const record = await runs.get(runId);
    expect(record?.status).toBe('canceled');
    expect(record?.cancelRequestedAt).not.toBeNull();
    expect(record?.reason).toContain("cancellation was requested while stage 'first' ran");

    const claim = await pool.query<{ applied_at: Date | null; owner_token: string | null }>(
      'SELECT applied_at, owner_token FROM stage_effect WHERE run_id = $1 ORDER BY stage_key',
      [runId],
    );
    // One row: the stage that ran, completed by the attempt that owned it, its token intact.
    expect(claim.rows).toHaveLength(1);
    expect(claim.rows[0]?.applied_at).not.toBeNull();
    expect(claim.rows[0]?.owner_token).toMatch(/^[0-9a-f-]{36}$/);
    // The stage that never started was never claimed.
    const second = await pool.query('SELECT 1 FROM stage_effect WHERE run_id = $1 AND stage_key = $2', [
      runId,
      'second',
    ]);
    expect(second.rowCount).toBe(0);
    // Nothing was put back on the operator's stalled-claim worklist by the cancellation.
    expect((await runs.listStalledEffects(1000, runId)).some((effect) => effect.runId === runId)).toBe(false);
    expect((await events.verify()).valid).toBe(true);
  });

  it('leaves an unresolved stage unresolved, its claim stalled and the run open', async () => {
    const runId = `${TAG}-unresolved`;
    const request = stagedRequest(runId);
    await runs.request({ runId, kind: 'build', actor: 'operator' });

    const result = await executorFor({
      first: {
        run: async () => {
          await runs.requestCancel(runId, { actor: 'operator', reason: 'stop, but say what you know' });
          // A body that fails without declaring its outcome: an effect may already have happened.
          throw new Error('the provider never answered');
        },
      },
      second: { run: () => Promise.resolve({ detail: 'never' }) },
    }).execute(request);

    // Unresolved, not canceled: the cancellation is a fact about intent, not about the effect.
    expect(result.status).toBe('unresolved');
    expect(result.stages[0]?.status).toBe('unresolved');
    const record = await runs.get(runId);
    expect(record?.status).toBe('unresolved');
    expect(record?.cancelRequestedAt).not.toBeNull();

    const claim = await pool.query<{ applied_at: Date | null; owner_token: string | null }>(
      'SELECT applied_at, owner_token FROM stage_effect WHERE run_id = $1',
      [runId],
    );
    expect(claim.rows[0]).toMatchObject({ applied_at: null });
    expect(claim.rows[0]?.owner_token).not.toBeNull();
    // It stays on the worklist, unowned by nobody and un-retryable: exactly as without a cancellation.
    expect(await effects.claim({ runId, stageKey: 'first', effectKey: 'first' }, 'retry', randomUUID()))
      .toBe('stalled');
    expect((await runs.listStalledEffects(1000, runId)).some((effect) => effect.runId === runId)).toBe(true);
  });

  it('reports a canceled verdict on the run record the API reads', async () => {
    const runId = `${TAG}-read`;
    await runs.request({ runId, kind: 'build', actor: 'operator' });
    await runs.requestCancel(runId, { actor: 'operator', reason: 'visible to the operator' });

    const listed = await runs.list({ status: 'canceled', limit: 500 });
    expect(listed.some((run) => run.runId === runId)).toBe(false);
    await runs.finish(runId, 'canceled', 'cancellation was requested before the run started');
    expect((await runs.list({ status: 'canceled', limit: 500 })).map((run) => run.runId)).toContain(runId);
  });
});
