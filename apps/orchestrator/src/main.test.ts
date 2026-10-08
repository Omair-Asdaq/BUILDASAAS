import { describe, expect, it } from 'vitest';

import { bootstrapOrchestrator } from './main.js';

/**
 * A misconfigured process must refuse to start. These loaders existed but were never called at boot,
 * so a half-configured system came up and silently did nothing (audit finding C4).
 *
 * No connection is opened by any of these cases: configuration is validated before the first pool.
 */
describe('orchestrator bootstrap configuration', () => {
  it('refuses to start without DATABASE_URL', async () => {
    await expect(bootstrapOrchestrator({})).rejects.toThrow(/DATABASE_URL is required/);
  });

  it('refuses to start without REDIS_URL', async () => {
    await expect(bootstrapOrchestrator({ DATABASE_URL: 'postgres://localhost/db' })).rejects.toThrow(
      /REDIS_URL is required/,
    );
  });

  it('refuses to start without the model configuration', async () => {
    await expect(
      bootstrapOrchestrator({
        DATABASE_URL: 'postgres://localhost/db',
        REDIS_URL: 'redis://localhost:6379',
      }),
    ).rejects.toThrow(/MODEL_API_KEY is required/);
  });

  it('rejects a queue attempt count that would silently disable retrying', async () => {
    await expect(
      bootstrapOrchestrator({
        DATABASE_URL: 'postgres://localhost/db',
        REDIS_URL: 'redis://localhost:6379',
        QUEUE_JOB_ATTEMPTS: '0',
      }),
    ).rejects.toThrow(/QUEUE_JOB_ATTEMPTS/);
  });
});
