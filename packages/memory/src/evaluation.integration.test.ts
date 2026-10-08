import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { PostgresEvaluationStore, createPool, runMigrations } from './index.js';

const databaseUrl = process.env.DATABASE_URL ?? '';

describe.skipIf(databaseUrl === '')('evaluation <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    await pool.query('TRUNCATE prompt_version');
    await pool.query('TRUNCATE eval_run');
  });

  afterAll(async () => {
    await pool.end();
  });

  it('persists prompt versions and eval runs', async () => {
    const store = new PostgresEvaluationStore(pool);
    await store.recordPromptVersion({ id: 'researcher/v1', hash: 'abc', template: 'hi', modelTier: 'L' });
    await store.recordPromptVersion({ id: 'researcher/v1', hash: 'def', template: 'hi2', modelTier: 'L' });

    await store.recordEvalRun({ agent: 'researcher', caseId: 'c1', agentVersion: 'researcher/v1', passed: true, judgeScore: 0.9 });
    await store.recordEvalRun({ agent: 'researcher', caseId: 'c2', agentVersion: 'researcher/v1', passed: false });

    const tally = await store.countByAgent();
    expect(tally['researcher']).toEqual({ total: 2, passed: 1 });
  });
});
