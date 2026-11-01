import { PostgresEffectLedger, PostgresEventLog, PostgresRunStore, createPool, runMigrations } from '@buildasaas/memory';
import { Tracer } from '@buildasaas/observability';
import { PolicyEngine } from '@buildasaas/policy';
import { NO_PROVENANCE, RunExecutor } from '@buildasaas/runtime';
import type { EventSink, RunRequest, StageHandler } from '@buildasaas/runtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildProcessor } from './index.js';
import { integrationGate } from './integration.js';

const databaseUrl = process.env.DATABASE_URL ?? '';

/** Real Postgres. The real ledger, the real event log; only the failure is injected. */
const gate = integrationGate(['DATABASE_URL']);

describe.skipIf(!gate.enabled)('effect integrity <-> postgres', () => {
  let pool!: ReturnType<typeof createPool>;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  /** Fails the Nth append of a given type, then behaves normally — a fault injected at the audit boundary. */
  function sinkFailingOn(inner: EventSink, type: string, times: number): EventSink {
    let remaining = times;
    return {
      append: (input) => {
        if (input.type === type && remaining > 0) {
          remaining -= 1;
          return Promise.reject(new Error(`injected audit failure on '${type}'`));
        }
        return inner.append(input);
      },
    };
  }

  function assemble(
    sink: EventSink,
    effects: PostgresEffectLedger,
    handlers: Record<string, StageHandler>,
  ): RunExecutor {
    return new RunExecutor({
      tracer: new Tracer(),
      policy: new PolicyEngine({ allowedActions: ['read'] }),
      eventLog: sink,
      effects,
      runs: new PostgresRunStore(pool),
      handlers,
      resolveProvenance: NO_PROVENANCE,
    });
  }

  function request(runId: string): RunRequest {
    return {
      runId,
      actor: 'effect-integrity',
      kind: 'build',
      stages: [{ key: 'charge', action: 'read', resource: 'billing' }],
    };
  }

  async function appliedRow(runId: string): Promise<{ applied: boolean } | undefined> {
    const rows = await pool.query<{ applied: boolean }>(
      'SELECT (applied_at IS NOT NULL) AS applied FROM stage_effect WHERE run_id = $1',
      [runId],
    );
    return rows.rows[0];
  }

  it('does not report success if the claimed effect row disappears before completion', async () => {
    const log = new PostgresEventLog(pool);
    const effects = new PostgresEffectLedger(pool);
    const runId = `run-missing-claim-${Date.now()}`;
    await new PostgresRunStore(pool).request({ runId, kind: 'build', actor: 'effect-integrity' });
    const key = { runId, stageKey: 'charge', effectKey: 'charge' };
    const executor = assemble(log, effects, { charge: { run: async () => {
      // Simulate an unsafe database deletion after the body has begun.
      await pool.query('DELETE FROM stage_effect WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3',
        [key.runId, key.stageKey, key.effectKey]);
      return { detail: 'fake effect completed' };
    } } });
    const result = await executor.execute(request(runId));
    expect(result.status).toBe('unresolved');
    expect((await new PostgresRunStore(pool).get(runId))?.status).toBe('unresolved');
    const types = (await log.readByRun(runId)).map((event) => event.type);
    expect(types).toContain('stage.unresolved');
    expect(types).not.toContain('stage.succeeded');
    expect(await appliedRow(runId)).toBeUndefined();
  });

  it('does not let an old executor complete a claim that was released and recreated', async () => {
    const log = new PostgresEventLog(pool);
    const effects = new PostgresEffectLedger(pool);
    const runId = `run-replaced-claim-${Date.now()}`;
    await new PostgresRunStore(pool).request({ runId, kind: 'build', actor: 'effect-integrity' });
    const key = { runId, stageKey: 'charge', effectKey: 'charge' };
    const executor = assemble(log, effects, { charge: { run: async () => {
      const row = await pool.query<{ owner_token: string }>(
        'SELECT owner_token FROM stage_effect WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3',
        [key.runId, key.stageKey, key.effectKey]);
      const owner = row.rows[0]?.owner_token;
      if (typeof owner !== 'string') throw new Error('fixture did not find the first claim owner');
      await effects.release(key, owner);
      expect(await effects.claim(key, 'replacement', 'fixture-replacement-owner')).toBe('claimed');
      return { detail: 'fake old effect completed' };
    } } });
    const result = await executor.execute(request(runId));
    expect(result.status).toBe('unresolved');
    expect(await effects.claim(key, 'probe', 'fixture-probe-owner')).toBe('stalled');
    expect((await appliedRow(runId))?.applied).toBe(false);
    const types = (await log.readByRun(runId)).map((event) => event.type);
    expect(types).toContain('stage.unresolved');
    expect(types).not.toContain('stage.succeeded');
  });

  it('applies the effect once when the same work is delivered twice and nothing fails', async () => {
    const log = new PostgresEventLog(pool);
    const effects = new PostgresEffectLedger(pool);
    const runId = `run-happy-${Date.now()}`;
    await new PostgresRunStore(pool).request({ runId, kind: 'build', actor: 'effect-integrity' });
    let invocations = 0;
    const processor = buildProcessor(
      assemble(log, effects, {
        charge: {
          run: () => {
            invocations += 1;
            return Promise.resolve({ detail: 'charged' });
          },
        },
      }),
    );

    await processor({ runId, request: request(runId) });
    await expect(processor({ runId, request: request(runId) })).rejects.toThrow(/cannot start/i);

    // PROVEN: a redelivery of work already applied is refused rather than re-executed.
    expect(invocations).toBe(1);
    expect((await appliedRow(runId))?.applied).toBe(true);
  });

  /**
   * The audit's F1, now the regression test for the fix. Order inside the executor: the body runs,
   * `complete()` marks the effect applied, and only then is `stage.succeeded` appended. That append
   * failing used to reach a catch that called `release()`, which deleted the applied claim, so the
   * next delivery claimed it again and applied the effect a second time.
   *
   * This test is the definition of done for the fix: it was `it.fails` while the defect existed.
   */
  it('does not re-apply the effect when the success event fails to persist (F1)', async () => {
    const log = new PostgresEventLog(pool);
    const effects = new PostgresEffectLedger(pool);
    const runId = `run-audit-fail-${Date.now()}`;
    await new PostgresRunStore(pool).request({ runId, kind: 'build', actor: 'effect-integrity' });
    let invocations = 0;
    const processor = buildProcessor(
      assemble(sinkFailingOn(log, 'stage.succeeded', 1), effects, {
        charge: {
          run: () => {
            invocations += 1;
            return Promise.resolve({ detail: 'charged' });
          },
        },
      }),
    );

    await processor({ runId, request: request(runId) });
    const afterFirst = invocations;
    const rowAfterFirst = await appliedRow(runId);
    const firstTypes = (await log.read())
      .filter((event) => JSON.stringify(event.payload).includes(runId))
      .map((event) => event.type);

    // A redelivery of the same logical work — exactly what a worker crash or a re-run produces.
    await expect(processor({ runId, request: request(runId) })).rejects.toThrow(/cannot start/i);
    const secondTypes = (await log.read())
      .filter((event) => JSON.stringify(event.payload).includes(runId))
      .map((event) => event.type);

    console.log(
      `[F1] invocations after the failed-persistence delivery: ${afterFirst}; applied: ${JSON.stringify(rowAfterFirst)}; ` +
        `events: ${firstTypes.join(', ')}; invocations after redelivery: ${invocations}; ` +
        `replay recorded on redelivery: ${secondTypes.includes('stage.idempotent_replay')}`,
    );

    // The effect runs once, its record survives the failed completion write, and the outcome is
    // reported as unresolved rather than as a failure.
    expect(invocations).toBe(1);
    expect(rowAfterFirst?.applied).toBe(true);
    expect(firstTypes).toContain('stage.unresolved');
    expect(firstTypes).not.toContain('stage.succeeded');
    expect(secondTypes).not.toContain('stage.idempotent_replay');
  });

  /**
   * The mechanism behind F1, asserted directly: a failure to persist the success event no longer
   * destroys the durable record that the effect was applied. The external side effect cannot be
   * rolled back, so losing its record is what made the duplicate possible.
   */
  it('keeps the applied-effect record when the success event fails to persist (F1 root cause)', async () => {
    const log = new PostgresEventLog(pool);
    const effects = new PostgresEffectLedger(pool);
    const runId = `run-record-kept-${Date.now()}`;
    await new PostgresRunStore(pool).request({ runId, kind: 'build', actor: 'effect-integrity' });
    const processor = buildProcessor(
      assemble(sinkFailingOn(log, 'stage.succeeded', 1), effects, {
        charge: { run: () => Promise.resolve({ detail: 'charged' }) },
      }),
    );

    const result = await processor({ runId, request: request(runId) });

    expect(result).toBeUndefined();
    // Applied, and still recorded as applied after the failed completion write.
    expect((await appliedRow(runId))?.applied).toBe(true);
  });

  /**
   * A crash between claiming and completing (the effect may or may not have landed) is refused on
   * redelivery and reported as stalled — which is correct — but nothing ever reconciles it, and the
   * run is recorded as *failed* even though the effect may have succeeded.
   */
  it('refuses a redelivery of a claim that never completed, and never reconciles it', async () => {
    const log = new PostgresEventLog(pool);
    const effects = new PostgresEffectLedger(pool);
    const runId = `run-stalled-${Date.now()}`;
    await new PostgresRunStore(pool).request({ runId, kind: 'build', actor: 'effect-integrity' });
    let invocations = 0;
    const handlers = {
      charge: {
        run: () => {
          invocations += 1;
          return Promise.resolve({ detail: 'charged' });
        },
      },
    };

    // What a worker crash between claim and completion leaves behind: claimed, never applied.
    await effects.claim({ runId, stageKey: 'charge', effectKey: 'charge' }, 'read', 'fixture-owner');

    const processor = buildProcessor(assemble(log, effects, handlers));
    const result = await processor({ runId, request: request(runId) });

    const events = (await log.read()).filter((event) =>
      JSON.stringify(event.payload).includes(runId),
    );
    const status = (await new PostgresRunStore(pool).get(runId))?.status;
    const row = await appliedRow(runId);

    console.log(
      `[stalled] effect invocations: ${invocations}; ledger row: ${JSON.stringify(row)}; ` +
        `run status: ${status}; events: ${events.map((event) => event.type).join(', ')}`,
    );

    expect(result).toBeUndefined();
    expect(invocations).toBe(0);
    // The claim survives with `applied = false`: an unresolved effect that nothing repairs.
    expect(row?.applied).toBe(false);
    // The claim could also belong to a live worker, so this attempt must not close the run.
    expect(status).toBe('running');
    expect(events.map((event) => event.type)).toContain('run.deferred');
  });
});
