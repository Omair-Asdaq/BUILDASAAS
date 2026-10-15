import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { PostgresKnowledgeStore, advisoryLockKey, createPool, runMigrations, withAdvisoryLock } from './index.js';
import { describeDb, databaseUrl } from './test-gate.js';

describeDb('retention <-> postgres integration', () => {
  let pool: Pool;
  let store: PostgresKnowledgeStore;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    // No DELETE/TRUNCATE here: sibling gated suites (in this package and in apps/worker) run in
    // parallel against this database and write rows this suite would be destroying.
    store = new PostgresKnowledgeStore(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('applies migration 0010 (retention index)', async () => {
    const index = await pool.query("SELECT 1 FROM pg_indexes WHERE indexname = 'knowledge_retrieval_log_at'");
    expect(index.rowCount).toBe(1);
  });

  it('prunes old retrieval rows and keeps fresh ones (C2)', async () => {
    const now = Date.parse('2026-06-01T00:00:00.000Z');
    // Scoped to this run's own rows. The assertions were global counts, which raced the sibling
    // knowledge suite writing the same table — reproducing as `expected +0 to be 1` under parallel
    // execution. A unique task hash makes every assertion self-referential.
    const taskHash = `retention-${randomUUID()}`;
    await store.logRetrievalBatch([
      {
        id: randomUUID(),
        taskHash,
        itemId: 'i',
        role: 'coding',
        tier: 1,
        outcome: 'retrieved',
        at: '2026-01-01T00:00:00.000Z',
      },
      {
        id: randomUUID(),
        taskHash,
        itemId: 'i',
        role: 'coding',
        tier: 1,
        outcome: 'retrieved',
        at: '2026-05-31T00:00:00.000Z',
      },
    ]);

    // At least this run's stale row: a prune that deletes nothing is the defect being guarded.
    expect(await store.pruneRetrievalLog(30, now)).toBeGreaterThanOrEqual(1);

    const remaining = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM knowledge_retrieval_log WHERE task_hash = $1',
      [taskHash],
    );
    expect(remaining.rows[0]?.count).toBe('1');
  });

  it('never prunes the audit trail (the event log)', async () => {
    const before = await pool.query<{ max: string; count: string }>(
      'SELECT COALESCE(MAX(seq),0)::text AS max, count(*)::text AS count FROM event_log',
    );
    const boundary = before.rows[0]?.max ?? '0';

    // A unique, genuinely-old retrieval row, so the prune below has something of *ours* to remove
    // without reaching across the whole shared table. The cutoff (2026-06-01, 30-day retention)
    // leaves the sibling suites' rows — written "now" — untouched, so this cannot delete their data.
    const taskHash = `retention-audit-${randomUUID()}`;
    await store.logRetrievalBatch([
      {
        id: randomUUID(),
        taskHash,
        itemId: 'i',
        role: 'coding',
        tier: 1,
        outcome: 'retrieved',
        at: '2000-01-01T00:00:00.000Z',
      },
    ]);
    expect(await store.pruneRetrievalLog(30, Date.parse('2026-06-01T00:00:00.000Z'))).toBeGreaterThanOrEqual(1);

    // The audit trail (event_log) is untouched: appends only add higher sequence numbers, so
    // nothing at or below the boundary may disappear.
    const after = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM event_log WHERE seq <= $1',
      [boundary],
    );
    expect(after.rows[0]?.count).toBe(before.rows[0]?.count);

    // And our own stale row was the thing pruned.
    const remaining = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM knowledge_retrieval_log WHERE task_hash = $1',
      [taskHash],
    );
    expect(remaining.rows[0]?.count).toBe('0');
  });

  it('runs under an advisory lock and skips when another session holds it (C1)', async () => {
    const key = advisoryLockKey('memory.maintenance.test');
    const other = await pool.connect();
    try {
      // The two-int key form: `advisoryLockKey` returns a `[classid, objid]` pair, matching
      // `withAdvisoryLock`, so the counterparty must take/ release both halves.
      await other.query('SELECT pg_advisory_lock($1, $2)', [key[0], key[1]]);

      const skipped = await withAdvisoryLock(pool, key, () => Promise.resolve('should not run'));
      expect(skipped.ran).toBe(false);
      expect(skipped.result).toBeUndefined();
    } finally {
      await other.query('SELECT pg_advisory_unlock($1, $2)', [key[0], key[1]]);
      other.release();
    }

    const ran = await withAdvisoryLock(pool, key, () => Promise.resolve('done'));
    expect(ran).toEqual({ ran: true, result: 'done' });
  });
});
