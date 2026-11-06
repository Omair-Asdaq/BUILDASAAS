import { describe, expect, it, vi } from 'vitest';

import { bootstrapWorker, startScheduledConsumer } from './main.js';

describe('worker consumer startup ordering', () => {
  it('does not start consuming if scheduling fails', async () => {
    const start = vi.fn();
    await expect(startScheduledConsumer(() => Promise.reject(new Error('schedule failed')), start))
      .rejects.toThrow('schedule failed');
    expect(start).not.toHaveBeenCalled();
  });

  it('starts the consumer only after scheduling completes', async () => {
    const order: string[] = [];
    const worker = await startScheduledConsumer(() => { order.push('scheduled'); return Promise.resolve(); }, () => {
      order.push('started');
      return 'worker';
    });
    expect(order).toEqual(['scheduled', 'started']);
    expect(worker).toBe('worker');
  });
});

/** The consumer refuses to start on a configuration it cannot actually run with (audit finding C4). */
describe('worker bootstrap configuration', () => {
  it('refuses to start without DATABASE_URL', async () => {
    await expect(bootstrapWorker({})).rejects.toThrow(/DATABASE_URL is required/);
  });

  it('refuses to start without REDIS_URL', async () => {
    await expect(bootstrapWorker({ DATABASE_URL: 'postgres://localhost/db' })).rejects.toThrow(
      /REDIS_URL is required/,
    );
  });

  it('rejects a malformed REDIS_URL before it can surface as a connection error', async () => {
    await expect(
      bootstrapWorker({ DATABASE_URL: 'postgres://localhost/db', REDIS_URL: 'not a url' }),
    ).rejects.toThrow(/REDIS_URL is not a valid URL/);
  });

  it('rejects an invalid delivery identity mode before opening a connection', async () => {
    await expect(bootstrapWorker({ DATABASE_URL: 'postgres://localhost/db', REDIS_URL: 'redis://localhost:6379',
      WORKER_DELIVERY_IDENTITY: 'typo' })).rejects.toThrow(/WORKER_DELIVERY_IDENTITY/);
  });

  it('rejects an empty strict queue before opening a connection', async () => {
    await expect(bootstrapWorker({ DATABASE_URL: 'postgres://localhost/db', REDIS_URL: 'redis://localhost:6379',
      WORKER_DELIVERY_IDENTITY: 'strict' }, { queueName: ' ' })).rejects.toThrow(/non-empty worker queue/);
  });
});
