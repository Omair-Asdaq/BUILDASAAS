import { createPool, runMigrations } from '@buildasaas/memory';
import type { RunRequest, StageHandler } from '@buildasaas/runtime';
import { BullMqEngine } from '@buildasaas/workflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { integrationGate } from './integration.js';
import { bootstrapWorker } from './main.js';
import type { WorkerRuntime } from './main.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
const redisUrl = process.env.REDIS_URL ?? '';
/** Unique per run: a stale job on a reused queue name would make the assertions ambiguous. */
const QUEUE = `buildasaas-boot-${Date.now()}`;

/**
 * The proof the audit asked for: a producer and a consumer that actually run, against real Postgres
 * and Redis, with the **real** effect ledger in the path.
 *
 * This test could not be written before the entrypoints existed. The run path was assembled only
 * inside tests, and `effects` was supplied by nothing but test code, so at-most-once was a property
 * of the test suite rather than of the system.
 *
 * Everything in this file is gated: it is a `*.integration.test.ts` discovered by `pnpm verify:db`,
 * so a run in which it did not execute is reported as a skip, not as a pass.
 */
const gate = integrationGate(['DATABASE_URL', 'REDIS_URL']);

describe.skipIf(!gate.enabled)('worker bootstrap <-> postgres + redis', () => {
  let runtime!: WorkerRuntime;
  let engine!: BullMqEngine<RunRequest>;
  let pool!: ReturnType<typeof createPool>;

  const handlers: Record<string, StageHandler> = {
    'stage-a': { run: () => Promise.resolve({ detail: 'booted' }) },
  };

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    runtime = await bootstrapWorker(
      { ...process.env, POLICY_ALLOWED_ACTIONS: 'read' },
      { queueName: QUEUE, handlers },
    );
    engine = new BullMqEngine<RunRequest>(redisUrl, QUEUE);
  });

  afterAll(async () => {
    await engine.close();
    await runtime.close();
    await pool.end();
  });

  function makeRequest(runId: string): RunRequest {
    return {
      runId,
      actor: 'boot-test',
      kind: 'build',
      stages: [{ key: 'stage-a', action: 'read', resource: 'repo' }],
    };
  }

  it('boots, consumes a queued run, and records the applied effect in postgres', async () => {
    const request = makeRequest(`run-boot-${Date.now()}`);
    const done = new Promise<void>((resolve, reject) => {
      runtime.worker.once('completed', () => {
        resolve();
      });
      runtime.worker.once('failed', (_job, error) => {
        reject(error);
      });
    });

    await runtime.runs.request({ runId: request.runId, kind: request.kind, actor: request.actor });
    await engine.start({ runId: request.runId, request });
    await done;

    // The ledger row is applied: this is what proves the ledger is active in a running worker and
    // not merely a dependency the tests pass in.
    const rows = await pool.query<{ applied: boolean | null }>(
      'SELECT (applied_at IS NOT NULL) AS applied FROM stage_effect WHERE run_id = $1',
      [request.runId],
    );
    expect(rows.rows[0]?.applied).toBe(true);

    const mine = (await runtime.eventLog.read()).filter((event) =>
      JSON.stringify(event.payload).includes(request.runId),
    );
    expect(mine.map((event) => event.type)).toEqual(['run.started', 'stage.succeeded', 'run.finished']);
    expect(await runtime.eventLog.verify()).toEqual({ valid: true, brokenAtSeq: null });
  }, 30_000);
});
