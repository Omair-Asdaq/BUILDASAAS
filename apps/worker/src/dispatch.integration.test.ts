import { PostgresEventLog, createPool, runMigrations } from '@buildasaas/memory';
import { Tracer } from '@buildasaas/observability';
import { InMemoryEffectLedger, InMemoryRunStore, NO_PROVENANCE, RunExecutor } from '@buildasaas/runtime';
import type { RunRequest, StageHandler } from '@buildasaas/runtime';
import { BullMqEngine, createWorker } from '@buildasaas/workflow';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { buildProcessor } from './index.js';
import { integrationGate } from './integration.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
const redisUrl = process.env.REDIS_URL ?? '';
/** Unique per run: a stale job on a reused queue name would make these assertions ambiguous. */
const QUEUE = `buildasaas-dispatch-${Date.now()}`;

/**
 * The run path, end to end: producer → queue → worker → executor → event log.
 *
 * ADR 0010 puts the request in the job payload, so the second test asserts the property the design
 * was chosen for: between enqueue and consume the producer has written nothing, and the run still
 * completes. That test fails on the rejected design, where the worker re-reads a projection.
 */
const gate = integrationGate(['DATABASE_URL', 'REDIS_URL']);

describe.skipIf(!gate.enabled)('run dispatch <-> postgres + redis', () => {
  let pool: ReturnType<typeof createPool>;
  let engine: BullMqEngine<RunRequest> | undefined;
  let worker: ReturnType<typeof createWorker<RunRequest>> | undefined;
  const pending = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();

  const handlers: Record<string, StageHandler> = {
    'stage-a': { run: () => Promise.resolve({ detail: 'a done' }) },
    'stage-b': { run: () => Promise.resolve({ detail: 'b done' }) },
  };

  function makeExecutor(log: PostgresEventLog): RunExecutor {
    return new RunExecutor({
      tracer: new Tracer(),
      policy: { authorize: () => ({ result: 'allow', reason: 'ok', at: 'now' }) },
      eventLog: log,
      effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(),
      handlers,
      resolveProvenance: NO_PROVENANCE,
    });
  }

  function makeRequest(runId: string): RunRequest {
    return {
      runId,
      actor: 'dispatch-test',
      kind: 'build',
      stages: [
        { key: 'stage-a', action: 'read', resource: 'a' },
        { key: 'stage-b', action: 'read', resource: 'b' },
      ],
    };
  }

  /** Register the waiter before a worker exists, so the completion cannot be missed. */
  function awaitRun(runId: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      pending.set(runId, {
        resolve: () => {
          pending.delete(runId);
          resolve();
        },
        reject: (error) => {
          pending.delete(runId);
          reject(error);
        },
      });
    });
  }

  function spawnWorker(log: PostgresEventLog): void {
    const spawned = createWorker<RunRequest>(redisUrl, buildProcessor(makeExecutor(log)), {
      queueName: QUEUE,
    });
    spawned.on('completed', (job) => {
      if (job !== undefined) {
        pending.get(job.data.runId)?.resolve();
      }
    });
    spawned.on('failed', (job, error) => {
      if (job !== undefined) {
        pending.get(job.data.runId)?.reject(error);
      }
    });
    worker = spawned;
  }

  async function countEventsFor(runId: string): Promise<number> {
    const rows = await pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM event_log WHERE payload::text LIKE $1',
      [`%${runId}%`],
    );
    return Number(rows.rows[0]?.count ?? -1);
  }

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    // `event_log` is shared with the other gated suites (in this package and in packages/memory),
    // which run in parallel against this same database. Truncating it here would delete their rows
    // mid-run; every assertion below is scoped to this suite's own run id instead.
    engine = new BullMqEngine<RunRequest>(redisUrl, QUEUE);
  });

  afterEach(async () => {
    await worker?.close();
    worker = undefined;
    pending.clear();
  });

  afterAll(async () => {
    await engine?.close();
    await pool.end();
  });

  it('completes a run through the queue, recording every stage', async () => {
    const log = new PostgresEventLog(pool);
    const request = makeRequest(`run-dispatch-${Date.now()}`);

    spawnWorker(log);
    const done = awaitRun(request.runId);
    await engine?.start({ runId: request.runId, request });
    await done;

    const mine = (await log.read()).filter((event) =>
      JSON.stringify(event.payload).includes(request.runId),
    );
    const types = mine.map((event) => event.type);

    expect(types[0]).toBe('run.started');
    expect(types.filter((type) => type === 'stage.succeeded')).toHaveLength(2);
    expect(types[types.length - 1]).toBe('run.finished');
    expect(JSON.stringify(mine)).toContain('b done');
    expect(await log.verify()).toEqual({ valid: true, brokenAtSeq: null });
  }, 30_000);

  it('needs nothing the producer wrote (ADR 0010)', async () => {
    const request = makeRequest(`run-projection-free-${Date.now()}`);

    // No worker is running: enqueue, then prove the producer left no state behind for this run.
    await engine?.start({ runId: request.runId, request });
    expect(await countEventsFor(request.runId)).toBe(0);

    // A worker that starts afterwards completes the run from the payload alone.
    const done = awaitRun(request.runId);
    spawnWorker(new PostgresEventLog(pool));
    await done;

    const finished = (await new PostgresEventLog(pool).read()).filter(
      (event) =>
        event.type === 'run.finished' && JSON.stringify(event.payload).includes(request.runId),
    );
    expect(finished).toHaveLength(1);
  }, 30_000);
});
