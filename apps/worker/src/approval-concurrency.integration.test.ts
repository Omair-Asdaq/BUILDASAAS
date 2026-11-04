import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApprovalRecord } from '@buildasaas/approvals';
import { createPool, MIGRATIONS, PostgresApprovalStore } from '@buildasaas/memory';
import { DurableApprovalHandoff } from './approval-handoff.js';

// verify-db:requires BUILDASAAS_APPROVAL_CONCURRENCY_FIXTURE=1
// This test creates persistent fixture rows and applies two migrations. Never point it at a user database.
const databaseUrl = process.env.DATABASE_URL ?? '';
let fixture = false;
try {
  const url = new URL(databaseUrl);
  fixture = process.env.BUILDASAAS_APPROVAL_CONCURRENCY_FIXTURE === '1' &&
    url.hostname === '127.0.0.1' && url.port === '55435' &&
    /^\/(?:audit_approval_concurrency_|buildasaas_test_approval_concurrency_)[a-z0-9_]+$/.test(url.pathname);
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
    // Minimal additional tables for the real decision SQL and transactional event append.
    await pool.query('CREATE TABLE IF NOT EXISTS run (id text PRIMARY KEY, product_id text)');
    await pool.query(`CREATE TABLE IF NOT EXISTS event_log (
      seq bigserial PRIMARY KEY, actor text NOT NULL, type text NOT NULL, payload jsonb,
      prev_hash text NOT NULL, hash text NOT NULL, at timestamptz NOT NULL
    )`);
    await pool.query('CREATE TABLE IF NOT EXISTS event_log_tip (id int PRIMARY KEY, seq bigint, hash text)');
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

  it('rechecks project ownership after a concurrent ownership change commits', async () => {
    const input = proposal();
    await pool.query('INSERT INTO run (id, product_id) VALUES ($1, $2)', [input.runId, 'owned']);
    await store.record(input);
    const held = await pool.connect();
    let decision: Promise<Awaited<ReturnType<typeof store.decide>>> | undefined;
    try {
      await held.query('BEGIN');
      await held.query('UPDATE run SET product_id = $2 WHERE id = $1', [input.runId, 'foreign']);
      decision = store.decide(input.id, {
        outcome: 'approved', actor: 'fixture', role: null, rationale: '',
      }, undefined, ['owned']);
      let waiting = false;
      for (let i = 0; i < 100 && !waiting; i++) {
        const result = await pool.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM pg_stat_activity WHERE application_name = 'audit_approval_concurrency' AND wait_event_type = 'Lock' AND query LIKE '%UPDATE approval%'",
        );
        waiting = (result.rows[0]?.count ?? 0) > 0;
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 30));
      }
      expect(waiting).toBe(true);
    } finally {
      await held.query('COMMIT');
      held.release();
    }
    expect(await decision).toBeNull();
    expect((await store.get(input.id))?.decidedAt).toBeNull();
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

  it('rolls back approval creation if the raised-event construction fails', async () => {
    const input = proposal();
    await expect(store.getOrCreatePending(input, () => { throw new Error('fixture audit failure'); }))
      .rejects.toThrow('fixture audit failure');
    expect(await store.listByRun(input.runId)).toHaveLength(0);
  });

  it('rolls back a failed event insert and creates exactly one event on retry and reuse', async () => {
    const input = proposal();
    await expect(store.getOrCreatePending(input, () => ({
      actor: null as unknown as string, type: 'approval.raised', payload: { runId: input.runId },
    }))).rejects.toThrow();
    expect(await store.listByRun(input.runId)).toHaveLength(0);
    const audit = (record: ApprovalRecord) => ({
      actor: 'system:approvals', type: 'approval.raised', payload: { runId: record.runId, approvalId: record.id },
    });
    const created = await store.getOrCreatePending(proposal({ runId: input.runId }), audit);
    const reused = await store.getOrCreatePending(proposal({ runId: input.runId }), audit);
    expect(created.created).toBe(true);
    expect(reused.created).toBe(false);
    expect(reused.record.id).toBe(created.record.id);
    const events = await pool.query<{ payload: { approvalId: string } }>(
      "SELECT payload FROM event_log WHERE type = 'approval.raised' AND payload->>'runId' = $1", [input.runId],
    );
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]?.payload.approvalId).toBe(created.record.id);
  });

  it('persists and audits the same timeout outcome seen by both waiters', async () => {
    let joined = 0;
    let release!: () => void;
    const bothJoined = new Promise<void>((resolve) => { release = resolve; });
    const records = {
      getOrCreatePending: async (input: ApprovalRecord, audit: Parameters<typeof store.getOrCreatePending>[1]) => {
        const result = await store.getOrCreatePending(input, audit);
        if (++joined === 2) release();
        await bothJoined;
        return result;
      },
      get: store.get.bind(store),
      decide: store.decide.bind(store),
    };
    const handoff = new DurableApprovalHandoff({ records, timeoutMs: 0 });
    const runId = randomUUID();
    const request = { runId, stageId: 'review', gateKey: 'policy', operations: ['fixture action'] };
    const [first, second] = await Promise.all([handoff.raise(request), handoff.raise(request)]);
    expect(first.record.id).toBe(second.record.id);
    expect(first.record.outcome).toBe('escalated');
    expect(second.record.outcome).toBe('escalated');
    expect((await store.get(first.record.id))?.outcome).toBe('escalated');
    const events = await pool.query<{ payload: { outcome: string } }>(
      "SELECT payload FROM event_log WHERE type = 'approval.decided' AND payload->>'runId' = $1", [runId],
    );
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]?.payload.outcome).toBe('escalated');
  }, 10_000);
});
