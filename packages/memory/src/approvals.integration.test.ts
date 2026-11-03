import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { PostgresApprovalStore, createPool, runMigrations } from './index.js';
import type { ApprovalRecord } from '@buildasaas/approvals';
import { describeDb, databaseUrl } from './test-gate.js';

/**
 * Every row this suite writes is namespaced by a unique id and run id, and nothing is truncated: a
 * sibling gated suite runs in parallel against this same database, so `TRUNCATE approval` would delete
 * its rows mid-run. Assertions are scoped to this run's own ids instead.
 */
const ID = randomUUID();
const RUN = `run-approval-${Date.now()}`;

function record(overrides: Partial<ApprovalRecord>): ApprovalRecord {
  return {
    id: ID,
    runId: RUN,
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

describeDb('approval <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('persists an approval and its decision', async () => {
    const store = new PostgresApprovalStore(pool);
    const raisedAt = Date.now();
    await store.record(record({ raisedAt }));
    await store.decide(ID, {
      decidedAt: raisedAt + 42, outcome: 'approved', actor: 'alice',
      role: 'release-manager', rationale: 'ok',
    });

    const stored = await store.get(ID);
    expect(stored).toMatchObject({ outcome: 'approved', actor: 'alice', latencyMs: 42, rationale: 'ok' });
    expect(await store.listByRun(RUN)).toHaveLength(1);
  });
});
