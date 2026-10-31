import { PostgresRunStore, createPool, runMigrations } from '@buildasaas/memory';
import type { RunRequest } from '@buildasaas/runtime';
import type { WorkflowEngine } from '@buildasaas/workflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startRun } from './index.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
if (process.env.BUILDASAAS_INTEGRATION_TESTS === '1' && databaseUrl === '') {
  throw new Error('BUILDASAAS_INTEGRATION_TESTS=1 requires DATABASE_URL');
}

describe.skipIf(databaseUrl === '')('dispatch recovery <-> postgres', () => {
  let pool: ReturnType<typeof createPool>;
  let runs: PostgresRunStore;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    runs = new PostgresRunStore(pool);
  });

  afterAll(async () => { await pool.end(); });

  it('retains an accepted request without requiring a queue connection', async () => {
    const runId = `run-dispatch-failure-${Date.now()}`;
    const request: RunRequest = {
      runId, actor: 'operator', kind: 'build',
      stages: [{ key: 'plan', action: 'read', resource: 'model', params: { spec: 'fixture task' } }],
    };
    const engine: WorkflowEngine<RunRequest> = {
      start: () => Promise.reject(new Error('simulated queue failure')),
      signal: () => Promise.resolve(),
      status: () => Promise.resolve('pending'),
    };

    await expect(startRun(engine, runs, request)).resolves.toBeUndefined();
    expect((await runs.get(runId))?.status).toBe('pending');
    // The pre-fix version enqueued after inserting only metadata, leaving this value null on failure.
    const rows = await pool.query<{ request: unknown }>(
      `SELECT to_jsonb(r)->'dispatch_request' AS request FROM run r WHERE r.id = $1`, [runId],
    );
    expect(rows.rows[0]?.request).toEqual(request);
  });
});
