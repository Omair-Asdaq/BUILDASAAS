import { PostgresEffectLedger, PostgresEventLog, PostgresRunStore, createPool, runMigrations } from '@buildasaas/memory';
import { Tracer } from '@buildasaas/observability';
import { PolicyEngine } from '@buildasaas/policy';
import { NO_PROVENANCE, RunExecutor } from '@buildasaas/runtime';
import type { RunRequest } from '@buildasaas/runtime';
import { BullMqEngine, createWorker } from '@buildasaas/workflow';
import type { WorkflowEngine } from '@buildasaas/workflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildProcessor } from './index.js';
import { integrationGate } from './integration.js';
import { bootstrapWorker } from './main.js';
import { dispatchPendingRuns, submitPendingRun } from './pending-dispatch.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
const redisUrl = process.env.REDIS_URL ?? '';
const gate = integrationGate(['DATABASE_URL', 'REDIS_URL']);
const suite = `dispatch-recovery-${Date.now()}`;

describe.skipIf(!gate.enabled)('pending dispatch recovery <-> postgres + redis', () => {
  let pool: ReturnType<typeof createPool>;
  let runs: PostgresRunStore;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    runs = new PostgresRunStore(pool);
  });
  afterAll(async () => { await pool.end(); });

  function request(runId: string): RunRequest {
    return { runId, actor: 'fixture', kind: 'build', stages: [{ key: 'work', action: 'read', resource: 'fixture' }] };
  }

  it('deduplicates only identical internal requests for the same queue, including after start', async () => {
    const runId = `${suite}-submission`;
    const job = request(runId);
    const queueName = `${suite}-submission`;
    const engine: WorkflowEngine<RunRequest> = {
      start: () => Promise.reject(new Error('submission must not contact Redis')),
      signal: () => Promise.resolve(), status: () => Promise.resolve('pending'),
      getQueueName: () => queueName,
      getJobOptions: () => ({ attempts: 4, backoffMs: 75 }),
    };
    const submissions = await Promise.all([submitPendingRun(runs, engine, job), submitPendingRun(runs, engine, job)]);
    expect(submissions.sort()).toEqual(['created', 'existing']);
    expect(await runs.listPendingDispatches(`${queueName}-different`)).toEqual([]);
    expect((await runs.listPendingDispatches(queueName)).find((row) => row.runId === runId))
      .toMatchObject({ request: job, options: { attempts: 4, backoffMs: 75 } });
    await expect(submitPendingRun(runs, engine, { ...job, actor: 'different' })).rejects.toThrow(/already exists/);
    await expect(submitPendingRun(runs, { ...engine, getQueueName: () => `${queueName}-different` }, job))
      .rejects.toThrow(/already exists/);
    await runs.start(runId);
    expect(await runs.listPendingDispatches(queueName)).toEqual([]);
    await expect(submitPendingRun(runs, engine, job)).resolves.toBe('existing');
    await expect(submitPendingRun(runs, engine, { ...job, actor: 'different' })).rejects.toThrow(/already exists/);
  }, 30_000);

  it('retries a lost enqueue acknowledgment without repeating the effect', async () => {
    const runId = `${suite}-ack`;
    const job = request(runId);
    const queueName = `${suite}-ack`;
    const engine = new BullMqEngine<RunRequest>(redisUrl, queueName);
    const store = {
      listPendingDispatches: async (queue: string, limit?: number, retryAfterMs?: number) =>
        (await runs.listPendingDispatches(queue, limit, retryAfterMs)).filter((row) => row.runId === runId),
      markDispatchAttempt: (id: string) => runs.markDispatchAttempt(id),
    };
    let effects = 0;
    await runs.requestNew({ runId, kind: job.kind, actor: job.actor, dispatchRequest: job,
      dispatchOptions: { attempts: 5, backoffMs: 50 }, dispatchQueue: queueName });
    const lostAck: WorkflowEngine<RunRequest> = {
      start: async (input) => { await engine.start(input); throw new Error('simulated lost acknowledgment'); },
      signal: () => Promise.resolve(), status: () => Promise.resolve('pending'),
      getQueueName: () => queueName,
    };
    expect((await dispatchPendingRuns(store, lostAck, { retryAfterMs: 0 })).queueUnavailable).toBe(true);
    expect((await runs.get(runId))?.status).toBe('pending');
    expect((await dispatchPendingRuns(store, engine, { retryAfterMs: 0 })).submitted).toBe(1);

    const executor = new RunExecutor({
      tracer: new Tracer(), policy: new PolicyEngine({ allowedActions: ['read'] }),
      eventLog: new PostgresEventLog(pool), effects: new PostgresEffectLedger(pool), runs,
      handlers: { work: { run: () => { effects++; return Promise.resolve({ detail: 'fixture complete' }); } } },
      resolveProvenance: NO_PROVENANCE,
    });
    const worker = createWorker<RunRequest>(redisUrl, buildProcessor(executor), { queueName });
    try {
      const completed = await new Promise<{ attempts: number | undefined; backoff: unknown }>((resolve, reject) => {
        worker.once('completed', (delivered) => resolve({ attempts: delivered.opts.attempts, backoff: delivered.opts.backoff }));
        worker.once('failed', (_delivered, error) => reject(error));
      });
      expect(effects).toBe(1);
      expect(completed.attempts).toBe(5);
      expect(completed.backoff).toMatchObject({ type: 'exponential', delay: 50 });
      expect((await runs.get(runId))?.status).toBe('succeeded');
      const stored = await pool.query<{ dispatch_request: unknown }>('SELECT dispatch_request FROM run WHERE id = $1', [runId]);
      expect(stored.rows[0]?.dispatch_request).toBeNull();
    } finally {
      await worker.close();
      await engine.close();
    }
  }, 30_000);

  it('dispatches an accepted pending request after the worker starts', async () => {
    const runId = `${suite}-startup`;
    const job = request(runId);
    const queueName = `${suite}-startup`;
    await runs.requestNew({ runId, kind: job.kind, actor: job.actor, dispatchRequest: job,
      dispatchOptions: { attempts: 2, backoffMs: 25 }, dispatchQueue: queueName });
    let effects = 0;
    const runtime = await bootstrapWorker(
      { ...process.env, POLICY_ALLOWED_ACTIONS: 'read' },
      { queueName, handlers: { work: { run: () => { effects++; return Promise.resolve({ detail: 'fixture complete' }); } } } },
    );
    try {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline && (await runs.statusOf(runId)) === 'pending') {
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }
      while (Date.now() < deadline && (await runs.statusOf(runId)) === 'running') {
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }
      expect(effects).toBe(1);
      expect((await runs.get(runId))?.status).toBe('succeeded');
    } finally {
      await runtime.close();
    }
  }, 30_000);
});
