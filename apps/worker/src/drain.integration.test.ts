import { PostgresEpochStore, createPool, runMigrations } from '@buildasaas/memory';
import { BullMqEngine, createWorker } from '@buildasaas/workflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { EFFECT_CLAIM_EPOCH, assertQueueDrained, enforceDrain } from './drain.js';
import { assertDisposableEpochTarget, assertDisposableRedisTarget, integrationGate } from './integration.js';
import { bootstrapWorker } from './main.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
const redisUrl = process.env.REDIS_URL ?? '';
const gated = integrationGate(['DATABASE_URL', 'REDIS_URL']);
if (gated.enabled) {
  assertDisposableEpochTarget(databaseUrl, process.env.BUILDASAAS_DISPOSABLE_SERVICES);
  assertDisposableRedisTarget(redisUrl, process.env.BUILDASAAS_DISPOSABLE_SERVICES);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until the queue reports no connected consumer. */
async function awaitNoWorkers(engine: BullMqEngine, queueName: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if ((await engine.countWorkers()) === 0 && (await engine.countActive()) === 0) {
      return;
    }
    await sleep(25);
  }
  throw new Error(`queue '${queueName}' never drained`);
}

/** Waits until the queue sees at least one connected consumer. */
async function awaitOneWorker(engine: BullMqEngine): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if ((await engine.countWorkers()) > 0) {
      return;
    }
    await sleep(25);
  }
  throw new Error('the live worker never registered on the queue');
}

/**
 * The drain check against the real queue and database: a connected worker makes the new build refuse,
 * and that refusal is what stops an old generation from sharing the queue across
 * `0019_effect_claim_owner`. `getWorkers` reads the Redis client list, so the check sees a live socket
 * rather than a registration that outlives it.
 */
describe.skipIf(!gated.enabled)('worker drain check <-> postgres + redis', () => {
  let pool!: ReturnType<typeof createPool>;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('refuses while a live worker is connected, and passes once it has stopped', async () => {
    const queueName = `drain-probe-${Date.now()}`;
    const engine = new BullMqEngine(redisUrl, queueName);
    const worker = createWorker(redisUrl, () => Promise.resolve(), { queueName });
    try {
      await awaitOneWorker(engine);
      await expect(assertQueueDrained(engine, queueName)).rejects.toThrow(/not drained/);
    } finally {
      await worker.close();
    }

    await awaitNoWorkers(engine, queueName);
    await expect(assertQueueDrained(engine, queueName)).resolves.toBeUndefined();
    await engine.close();
  }, 30_000);

  it('does not record an epoch for a check that refused', async () => {
    const queueName = `drain-epoch-${Date.now()}`;
    const engine = new BullMqEngine(redisUrl, queueName);
    const epochs = new PostgresEpochStore(pool);
    const epoch = `test-epoch-${String(Date.now())}`;
    const worker = createWorker(redisUrl, () => Promise.resolve(), { queueName });
    try {
      await awaitOneWorker(engine);
      await expect(
        enforceDrain({ mode: 'always', probe: engine, epochs, queueName, epoch }),
      ).rejects.toThrow(/not drained/);
      expect(await epochs.current()).not.toBe(epoch);
    } finally {
      await worker.close();
      await engine.close();
    }
  }, 30_000);

  it('refuses to boot the worker while another consumer holds the queue, then boots when drained', async () => {
    const queueName = `drain-boot-${Date.now()}`;
    const epochs = new PostgresEpochStore(pool);
    // Force the boundary: a database that has already adopted the epoch would skip the check.
    await pool.query('DELETE FROM worker_epoch WHERE id = 1');
    const engine = new BullMqEngine(redisUrl, queueName);
    const live = createWorker(redisUrl, () => Promise.resolve(), { queueName });
    try {
      await awaitOneWorker(engine);
      await expect(
        bootstrapWorker({ ...process.env, POLICY_ALLOWED_ACTIONS: 'read' }, { queueName }),
      ).rejects.toThrow(/not drained/);
      // A refused boot records nothing, so the next attempt checks again rather than trusting it.
      expect(await epochs.current()).toBeNull();
    } finally {
      await live.close();
    }

    await awaitNoWorkers(engine, queueName);
    const runtime = await bootstrapWorker(
      { ...process.env, POLICY_ALLOWED_ACTIONS: 'read' },
      { queueName, handlers: {} },
    );
    try {
      expect(await epochs.current()).toBe(EFFECT_CLAIM_EPOCH);
    } finally {
      await runtime.close();
      await engine.close();
    }
  }, 60_000);
});
