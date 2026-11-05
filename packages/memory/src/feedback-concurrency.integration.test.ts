import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';

import { PostgresKnowledgeStore } from './knowledge-store.js';

// verify-db:requires BUILDASAAS_FEEDBACK_FIXTURE=1
const enabled = process.env.BUILDASAAS_FEEDBACK_FIXTURE === '1';
const url = process.env.DATABASE_URL ?? '';

describe.skipIf(!enabled)('concurrent feedback in isolated PostgreSQL', () => {
  it('serializes feedback and retains unrelated columns', async () => {
    const target = new URL(url);
    if (target.hostname !== '127.0.0.1' || target.port !== '55435' || target.pathname !== '/precision_after') {
      throw new Error('feedback test requires the dedicated loopback PostgreSQL fixture');
    }
    const schema = `audit_feedback_${randomUUID().replaceAll('-', '')}`;
    const admin = new Pool({ connectionString: url });
    let fixture: Pool | undefined;
    let created = false;
    try {
      await admin.query(`CREATE SCHEMA "${schema}"`);
      created = true;
      await admin.query(`CREATE TABLE "${schema}".knowledge_item (
        id uuid PRIMARY KEY, retrieval_score numeric NOT NULL, scope text NOT NULL, statement text NOT NULL
      )`);
      const id = randomUUID();
      await admin.query(`INSERT INTO "${schema}".knowledge_item VALUES ($1, 0.5, 'project', 'preserved')`, [id]);
      fixture = new Pool({ connectionString: url, options: `-c search_path=${schema}`, application_name: schema, max: 2 });
      const store = new PostgresKnowledgeStore(fixture);
      const locker = await admin.connect();
      let updates: Awaited<ReturnType<typeof store.applyFeedback>>[];
      let locked = false;
      try {
        await locker.query('BEGIN');
        locked = true;
        await locker.query(`UPDATE "${schema}".knowledge_item SET statement = 'changed while locked' WHERE id = $1`, [id]);
        const pending = Promise.all([
          store.applyFeedback([id], { usedItemIds: [id], success: true }),
          store.applyFeedback([id], { usedItemIds: [id], success: true }),
        ]);
        // Observe both sessions blocked on the same row before releasing it. This makes a
        // read-before-write implementation lose an update, instead of relying on scheduling luck.
        try {
          let waiting = 0;
          const deadline = Date.now() + 5_000;
          while (waiting < 2 && Date.now() < deadline) {
            const result = await admin.query<{ count: number }>(
              `SELECT count(*)::int AS count FROM pg_stat_activity
               WHERE application_name = $1 AND wait_event_type = 'Lock'`, [schema],
            );
            waiting = result.rows[0]?.count ?? 0;
            if (waiting < 2) await new Promise((resolve) => setTimeout(resolve, 20));
          }
          expect(waiting).toBe(2);
        } finally {
          await locker.query('COMMIT');
          locked = false;
          updates = await pending;
        }
      } finally {
        if (locked) await locker.query('ROLLBACK').catch(() => {});
        locker.release();
      }
      const row = await admin.query<{ score: number; statement: string }>(
        `SELECT retrieval_score::float8 AS score, statement FROM "${schema}".knowledge_item WHERE id = $1`, [id],
      );
      expect(row.rows[0]?.score).toBeCloseTo(0.7, 6);
      expect(row.rows[0]?.statement).toBe('changed while locked');
      expect(updates.flat().map((update) => update.previousScore).sort()).toEqual([0.5, 0.6]);
    } finally {
      await fixture?.end();
      if (created) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      await admin.end();
    }
  }, 20_000);
});
