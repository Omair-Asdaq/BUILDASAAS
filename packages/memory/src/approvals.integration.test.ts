import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { PostgresApprovalStore, createPool, runMigrations } from './index.js';
import type { ApprovalRecord } from '@buildasaas/approvals';

const databaseUrl = process.env.DATABASE_URL ?? '';
const ID = '11111111-1111-1111-1111-111111111111';

function record(overrides: Partial<ApprovalRecord>): ApprovalRecord {
  return {
    id: ID,
    runId: 'run-1',
    stageId: 'stage-7.3',
    gateKey: 'release',
    operations: ['kubectl apply -f release.yaml'],
    requiredRoles: ['release-manager'],
    raisedAt: Date.now(),
    decidedAt: null,
    outcome: null,
    actor: null,
    role: null,
    rationale: null,
    latencyMs: null,
    ...overrides,
  };
}

describe.skipIf(databaseUrl === '')('approval <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    await pool.query('TRUNCATE approval');
  });

  afterAll(async () => {
    await pool.end();
  });

  it('persists an approval and its decision', async () => {
    const store = new PostgresApprovalStore(pool);
    await store.record(record({}));
    await store.record(
      record({
        decidedAt: Date.now(),
        outcome: 'approved',
        actor: 'alice',
        role: 'release-manager',
        rationale: 'ok',
        latencyMs: 42,
      }),
    );

    const stored = await store.get(ID);
    expect(stored).toMatchObject({ outcome: 'approved', actor: 'alice', latencyMs: 42, rationale: 'ok' });
    expect(await store.listByRun('run-1')).toHaveLength(1);
  });
});
