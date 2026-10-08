import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { PostgresKnowledgeStore, advisoryLockKey, createPool, runMigrations, withAdvisoryLock } from './index.js';

const databaseUrl = process.env.DATABASE_URL ?? '';

describe.skipIf(databaseUrl === '')('retention <-> postgres integration', () => {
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

    await store.pruneRetrievalLog(0, Date.parse('2030-01-01T00:00:00.000Z'));

    // Scoped to the rows that existed before the prune: sibling suites append to the same event log
    // concurrently, so a global before/after count also races. Appends only add higher sequence
    // numbers, so nothing at or below the boundary may disappear.
    const after = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM event_log WHERE seq <= $1',
      [boundary],
    );
    expect(after.rows[0]?.count).toBe(before.rows[0]?.count);
  });

  it('runs under an advisory lock and skips when another session holds it (C1)', async () => {
    const key = advisoryLockKey('memory.maintenance.test');
    const other = await pool.connect();
    try {
      await other.query('SELECT pg_advisory_lock($1)', [key]);

      const skipped = await withAdvisoryLock(pool, key, () => Promise.resolve('should not run'));
      expect(skipped.ran).toBe(false);
      expect(skipped.result).toBeUndefined();
    } finally {
      await other.query('SELECT pg_advisory_unlock($1)', [key]);
      other.release();
    }

    const ran = await withAdvisoryLock(pool, key, () => Promise.resolve('done'));
    expect(ran).toEqual({ ran: true, result: 'done' });
  });
});
