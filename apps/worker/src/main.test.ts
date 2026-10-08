import { describe, expect, it } from 'vitest';

import { bootstrapWorker } from './main.js';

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
});
