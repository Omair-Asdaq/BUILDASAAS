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
      fixture = new Pool({ connectionString: url, options: `-c search_path=${schema}`, max: 2 });
      const store = new PostgresKnowledgeStore(fixture);
      const updates = await Promise.all([
        store.applyFeedback([id], { usedItemIds: [id], success: true }),
        store.applyFeedback([id], { usedItemIds: [id], success: true }),
      ]);
      const row = await admin.query<{ score: number; statement: string }>(
        `SELECT retrieval_score::float8 AS score, statement FROM "${schema}".knowledge_item WHERE id = $1`, [id],
      );
      expect(row.rows[0]?.score).toBeCloseTo(0.7, 6);
      expect(row.rows[0]?.statement).toBe('preserved');
      expect(updates.flat().map((update) => update.previousScore).sort()).toEqual([0.5, 0.6]);
    } finally {
      await fixture?.end();
      if (created) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
      await admin.end();
    }
  }, 20_000);
});
