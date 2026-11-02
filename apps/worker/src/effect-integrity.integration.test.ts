import {
  EFFECT_WRITE_EPOCH,
  EFFECT_WRITE_EPOCH_SETTING,
  PostgresEffectLedger,
  PostgresEventLog,
  PostgresRunStore,
  createPool,
  runMigrations,
} from '@buildasaas/memory';
import { Tracer } from '@buildasaas/observability';
import { PolicyEngine } from '@buildasaas/policy';
import { NO_PROVENANCE, RunExecutor } from '@buildasaas/runtime';
import type { EventSink, RunRequest, StageHandler } from '@buildasaas/runtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildProcessor } from './index.js';
import { integrationGate } from './integration.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
/** The pool this package is given by `@buildasaas/memory`; `pg` is not a dependency of this app. */
type Pool = ReturnType<typeof createPool>;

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

  /**
   * Deletes a claim as the only kind of writer that can since `0021_stage_effect_epoch_guard`: one that
   * attests the epoch inside its transaction. An old build cannot do this at all — that is what the
   * guard is for — so this fixture is the hardest case left: a writer that really may remove the row.
   */
  async function deleteAttested(key: {
    runId: string;
    stageKey: string;
    effectKey: string;
  }): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT set_config($1, $2, true)', [
        EFFECT_WRITE_EPOCH_SETTING,
        EFFECT_WRITE_EPOCH,
      ]);
      await client.query(
        'DELETE FROM stage_effect WHERE run_id = $1 AND stage_key = $2 AND effect_key = $3',
        [key.runId, key.stageKey, key.effectKey],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  it('does not report success if the claimed effect row disappears before completion', async () => {
    const log = new PostgresEventLog(pool);
    const effects = new PostgresEffectLedger(pool);
    const runId = `run-missing-claim-${Date.now()}`;
    await new PostgresRunStore(pool).request({ runId, kind: 'build', actor: 'effect-integrity' });
    const key = { runId, stageKey: 'charge', effectKey: 'charge' };
    const executor = assemble(log, effects, { charge: { run: async () => {
      // Simulate an unsafe database deletion after the body has begun.
      await deleteAttested(key);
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
   * A pool proxy whose queries and checkouts fail once `engage()` is called: an **injected** database
   * outage (the server answers `ECONNREFUSED` in reality; here the client refuses before it reaches
   * the server), not a stopped container. With `match`, only the statements naming that SQL fail, so a
   * single write can be lost while the rest of the database still answers.
   */
  function outagePool(
    inner: Pool,
    match?: RegExp,
  ): { pool: Pool; engage: () => void; heal: () => void; refused: () => number } {
    let down = false;
    let refused = 0;
    const refuses = (prop: string | symbol, sql: unknown): boolean => {
      if (!down) {
        return false;
      }
      return match === undefined ? prop === 'query' || prop === 'connect' : prop === 'query' && match.test(String(sql));
    };
    const pool = new Proxy(inner, {
      get(target, prop) {
        const value: unknown = Reflect.get(target, prop, target);
        if ((prop === 'query' || prop === 'connect') && typeof value === 'function') {
          return (first?: unknown, ...rest: unknown[]) => {
            if (refuses(prop, first)) {
              refused += 1;
              return Promise.reject(
                new Error('connect ECONNREFUSED 127.0.0.1:55432 (injected database outage)'),
              );
            }
            return (value as (a?: unknown, ...more: unknown[]) => Promise<unknown>).call(target, first, ...rest);
          };
        }
        return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
      },
    });
    return {
      pool,
      engage: () => {
        down = true;
      },
      heal: () => {
        down = false;
      },
      refused: () => refused,
    };
  }

  /** Every store the executor uses, all built over one (possibly failing) pool. */
  function storesOver(pool: Pool): {
    log: PostgresEventLog;
    effects: PostgresEffectLedger;
    runs: PostgresRunStore;
  } {
    return {
      log: new PostgresEventLog(pool),
      effects: new PostgresEffectLedger(pool),
      runs: new PostgresRunStore(pool),
    };
  }

  function executorOver(
    stores: { log: PostgresEventLog; effects: PostgresEffectLedger; runs: PostgresRunStore },
    body: StageHandler['run'],
  ): RunExecutor {
    return new RunExecutor({
      tracer: new Tracer(),
      policy: new PolicyEngine({ allowedActions: ['read'] }),
      eventLog: stores.log,
      effects: stores.effects,
      runs: stores.runs,
      handlers: { charge: { run: body } },
      resolveProvenance: NO_PROVENANCE,
    });
  }

  /**
   * Row "PostgreSQL outage": the database stops answering while the stage body is running. The effect
   * has been applied in memory and its completion cannot be written, so nothing may claim success:
   * the run keeps no terminal verdict, the claim stays unapplied, and the recovery worklist — not a
   * silent retry — is what surfaces it afterwards.
   */
  it('keeps no terminal verdict and fabricates no completion when the database fails mid-stage', async () => {
    const outage = outagePool(pool);
    const stores = storesOver(outage.pool);
    const runId = `run-outage-${Date.now()}`;
    await stores.runs.request({ runId, kind: 'build', actor: 'effect-integrity' });
    let invocations = 0;
    const executor = executorOver(stores, () => {
      invocations += 1;
      // The effect has happened; the database goes away before its completion can be recorded.
      outage.engage();
      return Promise.resolve({ detail: 'fake effect applied' });
    });

    await expect(executor.execute(request(runId))).rejects.toThrow(/injected database outage/);
    outage.heal();

    expect(invocations).toBe(1);
    expect(outage.refused()).toBeGreaterThan(0);

    const record = await stores.runs.get(runId);
    // Not `succeeded`, not `failed`, not `unresolved`: no verdict was ever written.
    expect(record?.status).toBe('running');
    expect(record?.finishedAt).toBeNull();
    // Only the events written before the outage exist: no stage completion was invented.
    expect((await stores.log.readByRun(runId)).map((event) => event.type)).toEqual(['run.started']);
    expect((await appliedRow(runId))?.applied).toBe(false);

    // The worklist an operator reads: the run is unfinished and its claim is stalled.
    expect((await stores.runs.listUnfinished(0)).some((run) => run.runId === runId)).toBe(true);
    expect(await stores.runs.countUnappliedEffects(runId)).toBe(1);

    // A redelivery does not re-apply the effect and does not close the run.
    await executor.execute(request(runId), { attempt: 1 });
    expect(invocations).toBe(1);
    const afterRedelivery = (await stores.log.readByRun(runId)).map((event) => event.type);
    expect(afterRedelivery).toContain('stage.effect_stalled');
    expect(afterRedelivery).toContain('run.deferred');
    expect(afterRedelivery).not.toContain('run.finished');
    expect((await stores.runs.get(runId))?.status).toBe('running');

    // Only an operator's attested resolution closes it, and it leaves the claim where it was.
    const resolved = await stores.runs.resolveStalled(
      runId,
      {
        status: 'unresolved',
        reason: 'database outage mid-stage; the effect outcome is unknown',
        evidence: { workStopped: true, reference: `OPS-outage-${runId}` },
      },
      (resolution) => ({ actor: 'operator', type: 'run.recovery_resolved', payload: resolution }),
    );
    expect(resolved).toMatchObject({ outcome: 'resolved', status: 'unresolved', stalledEffects: 1 });
    expect((await stores.runs.get(runId))?.status).toBe('unresolved');
    expect((await appliedRow(runId))?.applied).toBe(false);
    expect((await stores.log.verify()).valid).toBe(true);
  }, 30_000);

  /**
   * Row "PostgreSQL outage": the stage succeeds and only the **terminal verdict** cannot be written.
   * The effect is applied and recorded, so the honest record is a run with no verdict — the stage's
   * completion is durable, the run's outcome is not, and nothing may report one that was never stored.
   */
  it('leaves a run without a verdict when only the terminal write fails, and keeps the applied effect', async () => {
    const outage = outagePool(pool, /UPDATE run SET status/);
    const stores = storesOver(outage.pool);
    const runId = `run-outage-verdict-${Date.now()}`;
    await stores.runs.request({ runId, kind: 'build', actor: 'effect-integrity' });
    let invocations = 0;
    const executor = executorOver(stores, () => {
      invocations += 1;
      outage.engage();
      return Promise.resolve({ detail: 'fake effect applied' });
    });

    await expect(executor.execute(request(runId))).rejects.toThrow(/injected database outage/);
    outage.heal();

    expect(invocations).toBe(1);
    // The effect and its record survived: the completion was written before the verdict was attempted.
    expect((await appliedRow(runId))?.applied).toBe(true);
    const types = (await stores.log.readByRun(runId)).map((event) => event.type);
    expect(types).toContain('stage.succeeded');
    expect(types).not.toContain('run.finished');
    const record = await stores.runs.get(runId);
    expect(record?.status).toBe('running');
    expect(record?.finishedAt).toBeNull();
    expect((await stores.runs.listUnfinished(0)).some((run) => run.runId === runId)).toBe(true);
  }, 30_000);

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
