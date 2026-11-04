import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApprovalRecord } from '@buildasaas/approvals';
import { createPool, MIGRATIONS, PostgresApprovalStore } from '@buildasaas/memory';

// This test creates persistent fixture rows and applies two migrations. Never point it at a user database.
const databaseUrl = process.env.DATABASE_URL ?? '';
let fixture = false;
try {
  const url = new URL(databaseUrl);
  fixture = process.env.BUILDASAAS_APPROVAL_CONCURRENCY_FIXTURE === '1' &&
    url.hostname === '127.0.0.1' && url.port === '55435' &&
    /^\/audit_approval_concurrency_[a-z0-9_]+$/.test(url.pathname);
} catch { /* Missing or invalid URL: skip rather than connect. */ }
if (!fixture) process.stderr.write('approval concurrency integration: isolated fixture not configured (GATED OFF, NOT a pass)\n');

const describeFixture = fixture ? describe : describe.skip;
describeFixture('PostgreSQL pending approval concurrency', () => {
  let pool: ReturnType<typeof createPool>;
  let store: PostgresApprovalStore;
  const proposal = (overrides: Partial<ApprovalRecord> = {}): ApprovalRecord => ({
    id: randomUUID(), runId: randomUUID(), stageId: 'review', gateKey: 'policy',
    operations: ['execute fixture operation'], requiredRoles: [], raisedAt: Date.now(),
    decidedAt: null, outcome: null, actor: null, role: null, rationale: null, latencyMs: null,
    ...overrides,
  });
  beforeAll(async () => {
    pool = createPool(databaseUrl);
    for (const id of ['0003_approval', '0027_approval_latency_bigint']) {
      const migration = MIGRATIONS.find((item) => item.id === id);
      if (!migration) throw new Error(`missing migration ${id}`);
      await pool.query(migration.sql);
    }
    store = new PostgresApprovalStore(pool);
  });
  afterAll(async () => { await pool?.end(); });

  it('serializes contenders from separate database connections', async () => {
    const first = proposal();
    const second = proposal({ runId: first.runId });
    const identity = JSON.stringify([first.runId, first.stageId, first.gateKey, first.operations]);
    const held = await pool.connect();
    let contenders: Promise<Awaited<ReturnType<typeof store.getOrCreatePending>>[]> | undefined;
    try {
      await held.query('BEGIN');
      await held.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [identity]);
      contenders = Promise.all([store.getOrCreatePending(first), store.getOrCreatePending(second)]);
      // Observe both backend sessions waiting at the lock before releasing the fixture lock.
      let waiters = 0;
      for (let i = 0; i < 100 && waiters < 2; i++) {
        const result = await pool.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM pg_stat_activity WHERE application_name = 'audit_approval_concurrency' AND wait_event = 'advisory'",
        );
        waiters = result.rows[0]?.count ?? 0;
        if (waiters < 2) await new Promise((resolve) => setTimeout(resolve, 30));
      }
      expect(waiters).toBeGreaterThanOrEqual(2);
    } finally {
      await held.query('COMMIT');
      held.release();
    }
    const results = await contenders;
    expect(results?.filter((item) => item.created)).toHaveLength(1);
    expect(results?.[0]?.record.id).toBe(results?.[1]?.record.id);
    expect(await store.listByRun(first.runId)).toHaveLength(1);
  }, 10_000);

  it('does not weaken role requirements and keeps different operations separate', async () => {
    const original = proposal({ requiredRoles: ['admin'] });
    await store.getOrCreatePending(original);
    const reused = await store.getOrCreatePending(proposal({ runId: original.runId, requiredRoles: ['admin', 'viewer'] }));
    expect(reused.record.id).toBe(original.id);
    expect(reused.record.requiredRoles).toEqual(['admin']);
    const unrestricted = await store.getOrCreatePending(proposal({ runId: original.runId }));
    expect(unrestricted.record.id).toBe(original.id);
    expect(unrestricted.record.requiredRoles).toEqual(['admin']);
    const open = proposal();
    await store.getOrCreatePending(open);
    await expect(store.getOrCreatePending(proposal({ runId: open.runId, requiredRoles: ['admin'] })))
      .rejects.toThrow('weaker role requirements');
    const broad = proposal({ requiredRoles: ['admin', 'viewer'] });
    await store.getOrCreatePending(broad);
    await expect(store.getOrCreatePending(proposal({ runId: broad.runId, requiredRoles: ['admin'] })))
      .rejects.toThrow('weaker role requirements');
    const other = await store.getOrCreatePending(proposal({ runId: original.runId, operations: ['another operation'] }));
    expect(other.created).toBe(true);
    expect(await store.listByRun(original.runId)).toHaveLength(2);
  });
});
