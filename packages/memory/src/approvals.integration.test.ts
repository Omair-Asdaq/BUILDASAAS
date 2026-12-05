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
    expect(await store.listByRun(RUN)).toHaveLength(1);
  });

  it('round-trips a revise decision’s feedback, and refuses a second decision', async () => {
    const store = new PostgresApprovalStore(pool);
    const id = randomUUID();
    await store.record(record({ id, runId: `${RUN}-revise` }));

    const decided = await store.decide(id, {
      outcome: 'revise',
      actor: 'alice',
      role: 'release-manager',
      rationale: 'the steps are in the wrong order',
      feedback: 'put the migration before the deploy step',
    });

    expect(decided).toMatchObject({
      outcome: 'revise',
      feedback: 'put the migration before the deploy step',
      actor: 'alice',
    });
    // The feedback is on the single-record read, which is the only reader that selects it.
    expect((await store.get(id))?.feedback).toBe('put the migration before the deploy step');
    // The atomic-decide rule is unchanged: a decided row is not decided twice, and the first stands.
    expect(
      await store.decide(id, { outcome: 'denied', actor: 'bob', role: null, rationale: 'changed my mind' }),
    ).toBeNull();
    expect((await store.get(id))?.outcome).toBe('revise');
  });

  it('keeps the feedback and the plan text off the list queries', async () => {
    const store = new PostgresApprovalStore(pool);
    const id = randomUUID();
    const runId = `${RUN}-lists`;
    await store.record(record({ id, runId }));
    await store.decide(id, {
      outcome: 'edited',
      actor: 'alice',
      role: 'release-manager',
      rationale: 'I wrote the plan',
      planText: '1. do the only thing',
    });

    // Both are long fields nothing that lists approvals shows, so the list selects neither — and the
    // single-record read still has them.
    const listed = (await store.listByRun(runId)).find((entry) => entry.id === id);
    expect(listed).not.toHaveProperty('planText');
    expect(listed).not.toHaveProperty('feedback');
    expect((await store.get(id))?.planText).toBe('1. do the only thing');
  });
});
