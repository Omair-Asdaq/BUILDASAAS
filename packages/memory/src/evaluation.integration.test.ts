import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { PostgresEvaluationStore, createPool, runMigrations } from './index.js';
import { describeDb, databaseUrl } from './test-gate.js';

/** Unique per run. `countByAgent` is a global aggregate, so a namespaced agent keeps the assertion
 * self-referential without truncating a table a sibling suite is writing. */
const AGENT = `researcher-${Date.now()}`;

describeDb('evaluation <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('persists prompt versions and eval runs', async () => {
    const store = new PostgresEvaluationStore(pool);
    await store.recordPromptVersion({ id: `${AGENT}/v1`, hash: 'abc', template: 'hi', modelTier: 'L' });
    await store.recordPromptVersion({ id: `${AGENT}/v1`, hash: 'def', template: 'hi2', modelTier: 'L' });

    await store.recordEvalRun({ agent: AGENT, caseId: 'c1', agentVersion: `${AGENT}/v1`, passed: true, judgeScore: 0.9 });
    await store.recordEvalRun({ agent: AGENT, caseId: 'c2', agentVersion: `${AGENT}/v1`, passed: false });

    const tally = await store.countByAgent();
    expect(tally[AGENT]).toEqual({ total: 2, passed: 1 });
  });
});
