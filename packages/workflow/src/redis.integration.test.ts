import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Queue } from 'bullmq';
import type { Worker } from 'bullmq';

import { BullMqEngine, createWorker, redisConnection } from './index.js';
import type { WorkflowJobData } from './index.js';

// verify-db:requires REDIS_INTEGRATION=1 — this suite needs a live Redis, which the default
// `pnpm verify` does not start. Gated on an explicit opt-in so it is a named gate, never a silent
// skip: opting in without REDIS_URL fails loudly rather than reporting green.
const enabled = process.env.REDIS_INTEGRATION === '1';
const redisUrl = process.env.REDIS_URL ?? '';
if (enabled && redisUrl === '') {
  throw new Error('REDIS_INTEGRATION=1 requires REDIS_URL to be set — a silent skip is not a pass');
}
/**
 * Unique per run. It used to be a fixed name, which was a latent hazard on its own and became a real
 * one once Redis gained AOF: a stalled job from an earlier run would now survive a restart and be
 * redelivered to a later run's worker, making the assertions ambiguous.
 */
const QUEUE = `buildasaas-integration-${Date.now()}`;

describe.skipIf(!enabled)('workflow <-> redis integration', () => {
  let engine: BullMqEngine | undefined;
  let worker: Worker<WorkflowJobData> | undefined;

  beforeAll(() => {
    engine = new BullMqEngine(redisUrl, QUEUE);
  });

  afterAll(async () => {
    await worker?.close();
    await engine?.close();
  });

  it('deduplicates concurrent dispatches of the same job ID', async () => {
    const queueName = `${QUEUE}-dedupe`;
    const producer = new BullMqEngine(redisUrl, queueName, { attempts: 5, backoffMs: 50 });
    const inspector = new Queue<WorkflowJobData>(queueName, { connection: redisConnection(redisUrl) });
    const runId = `run-dedupe-${Date.now()}`;
    const request = { runId, actor: 'fixture', kind: 'build', stages: [] };
    try {
      await Promise.all([
        producer.start({ runId, request }),
        producer.start({ runId, request }),
      ]);
      const waiting = await inspector.getJobs(['wait', 'active', 'completed', 'failed']);
      expect(waiting.filter((job) => job.id === runId)).toHaveLength(1);
      const job = await inspector.getJob(runId);
      expect(job?.data.request).toEqual(request);
      expect(job?.opts.attempts).toBe(5);
      expect(job?.opts.backoff).toMatchObject({ type: 'exponential', delay: 50 });
    } finally {
      await inspector.close();
      await producer.close();
    }
  }, 30_000);

  it('delivers a run job to a worker and reports status', async () => {
    const activeEngine = engine;
    if (activeEngine === undefined) {
      throw new Error('engine not initialised');
    }

    let resolveCompleted: () => void = () => {};
    const completed = new Promise<void>((resolve) => {
      resolveCompleted = resolve;
    });

    const runId = `run-${Date.now()}`;
    let processedRunId: string | null = null;
    worker = createWorker(
      redisUrl,
      (data) => {
        processedRunId = data.runId;
        return Promise.resolve();
      },
      { queueName: QUEUE },
    );
    worker.on('completed', () => {
      resolveCompleted();
    });

    await activeEngine.start({
      runId,
      request: { runId, actor: 'test', kind: 'build', stages: [] },
    });
    await completed;

    expect(processedRunId).toBe(runId);
    expect(await activeEngine.status(runId)).toBe('succeeded');
  }, 30_000);

  it('prefers the run record over delivery state for a run verdict (R60)', async () => {
    const activeEngine = engine;
    if (activeEngine === undefined) {
      throw new Error('engine not initialised');
    }

    // A run with no job at all: the queue can only say 'pending', which is why the record matters.
    const unknownRun = `run-unknown-${Date.now()}`;
    expect(await activeEngine.status(unknownRun)).toBe('pending');

    const runId = `run-recorded-${Date.now()}`;
    const recording = new BullMqEngine(redisUrl, QUEUE, {}, {
      resolveRunStatus: (id) => Promise.resolve(id === runId ? 'unresolved' : null),
    });
    try {
      // The record is the authority: a run whose effect outcome is unknown is unresolved, and no
      // amount of queue state may report it as succeeded.
      expect(await recording.status(runId)).toBe('unresolved');
      // Without a record, the queue's state is all there is.
      await expect(recording.status(`run-absent-${Date.now()}`)).rejects.toThrow(/not found/i);
    } finally {
      await recording.close();
    }
  }, 30_000);

  it('registers the maintenance repeatable exactly once (ADR 0009)', async () => {
    const activeEngine = engine;
    if (activeEngine === undefined) {
      throw new Error('engine not initialised');
    }

    const queue = new Queue<WorkflowJobData>(QUEUE, { connection: redisConnection(redisUrl) });
    const data: WorkflowJobData = { runId: 'memory-maintenance', name: 'memory.maintain' };
    try {
      await activeEngine.schedule('memory.maintain', data, 60_000);
      await activeEngine.schedule('memory.maintain', data, 60_000);

      const repeatables = (await queue.getRepeatableJobs()).filter((job) => job.name === 'memory.maintain');
      expect(repeatables).toHaveLength(1);
      expect(Number(repeatables[0]?.every)).toBe(60_000);

      const key = repeatables[0]?.key;
      if (key === undefined) {
        throw new Error('expected a repeatable key');
      }
      await queue.removeRepeatableByKey(key);
    } finally {
      await queue.close();
    }
  }, 30_000);

  it('retries a failed job rather than losing it (R36)', async () => {
    const queueName = `${QUEUE}-retry`;
    const retryEngine = new BullMqEngine(redisUrl, queueName, { attempts: 3, backoffMs: 10 });
    let attempts = 0;
    let resolveCompleted: () => void = () => {};
    const completed = new Promise<void>((resolve) => {
      resolveCompleted = resolve;
    });

    const retryWorker = createWorker(
      redisUrl,
      () => {
        attempts += 1;
        return attempts < 2 ? Promise.reject(new Error('transient failure')) : Promise.resolve();
      },
      { queueName },
    );
    retryWorker.on('completed', () => {
      resolveCompleted();
    });

    try {
      await retryEngine.start({ runId: `run-retry-${Date.now()}`, request: {} });
      await completed;
      expect(attempts).toBe(2);
    } finally {
      await retryWorker.close();
      await retryEngine.close();
    }
  }, 30_000);
});
