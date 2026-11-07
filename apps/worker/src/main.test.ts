import { describe, expect, it } from 'vitest';

import { assertWorkerHasStages, bootstrapWorker } from './main.js';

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

/** `.env.example` leaves WORKER_HANDLERS empty; a worker configured only through a subsystem must boot. */
describe('a worker must be able to execute something', () => {
  const stage = { run: () => Promise.resolve({ detail: 'ok' }) };

  it('refuses a worker with no stage from any source, naming every way to supply one', () => {
    expect(() => assertWorkerHasStages({}, {})).toThrow(
      /AGENT_PATH_ROOT.*RESEARCH_PATH=1.*AGENT_MESH=1.*PHASE_PATH=1.*IMAGE_BUILD_ROOT.*DEPLOYMENT_PROVIDER.*WORKER_HANDLERS/,
    );
    expect(() => assertWorkerHasStages({ RESEARCH_PATH: '0' }, {})).toThrow(/no stage handlers/);
  });

  it('accepts handler modules alone, or a subsystem alone, with WORKER_HANDLERS unset', () => {
    expect(() => assertWorkerHasStages({}, { build: stage })).not.toThrow();
    expect(() => assertWorkerHasStages({ RESEARCH_PATH: '1' }, {})).not.toThrow();
    expect(() =>
      assertWorkerHasStages({ DEPLOYMENT_PROVIDER: 'simulated', DEPLOYMENT_ACTOR: 'deployer' }, {}),
    ).not.toThrow();
  });
});
