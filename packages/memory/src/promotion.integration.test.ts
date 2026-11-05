import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';

import { MemoryGovernor } from './governor.js';
import { PostgresKnowledgeStore } from './knowledge-store.js';

// verify-db:requires BUILDASAAS_PROMOTION_FIXTURE=1
const enabled = process.env.BUILDASAAS_PROMOTION_FIXTURE === '1';
const url = process.env.DATABASE_URL ?? '';

describe.skipIf(!enabled)('promotion against isolated PostgreSQL', () => {
  it('preserves feedback and rejects stale or deleted items', async () => {
    const target = new URL(url);
    if (target.hostname !== '127.0.0.1' || target.port !== '55435' || target.pathname !== '/precision_after') {
      throw new Error('promotion test requires the dedicated loopback PostgreSQL fixture');
    }
    const pool = new Pool({ connectionString: url });
    const client = await pool.connect();
    try {
      await client.query(`CREATE TEMP TABLE knowledge_item (
        id uuid PRIMARY KEY, layer text, status text, statement text, topic text, scope text,
        confidence numeric, project_id text, provenance jsonb, tags text[], retrieval_score numeric,
        created_at timestamptz, last_verified_at timestamptz, superseded_by text, deprecated boolean,
        stale boolean, content_hash text, failure jsonb, decision jsonb
      )`);
      await client.query(`CREATE TEMP TABLE knowledge_evidence (
        id uuid, item_id uuid, kind text, summary text, provenance jsonb, trust_label text, observed_at timestamptz
      )`);
      const localPool = {
        connect: () => Promise.resolve({ query: client.query.bind(client), release: () => {} }),
        query: client.query.bind(client),
      } as unknown as Pool;
      const store = new PostgresKnowledgeStore(localPool);
      const governor = new MemoryGovernor({ store });
      const observed = await governor.observe({
        kind: 'discovery', statement: 'use idempotency keys', topic: 'billing', scope: 'project',
        projectId: 'p1', confidence: 0.6, at: '2026-01-01T00:00:00.000Z',
        provenance: { source: 'fixture', date: '2026-01-01T00:00:00.000Z', verificationStatus: 'reproduced' },
        evidence: [{ kind: 'test', summary: 'verified', provenance: null, trustLabel: 'trusted',
          observedAt: '2026-01-01T00:00:00.000Z' }],
      });
      await store.saveItem({ ...observed, retrievalScore: 0.5 });
      const snapshot = (await store.getItem(observed.id, 'p1'))!;
      await governor.feedback([observed.id], { success: true });
      const signals = { independentObservations: 0, projects: [], reproducible: false,
        authoritativeSupport: false, contradictedByAuthority: false };
      await client.query('UPDATE knowledge_item SET scope = $2 WHERE id = $1', [observed.id, 'hypothetical']);
      await expect(governor.promote(snapshot, 'project_knowledge', signals)).rejects.toThrow(/changed or was deleted/);
      await client.query('UPDATE knowledge_item SET scope = $2 WHERE id = $1', [observed.id, snapshot.scope]);
      await client.query('UPDATE knowledge_evidence SET summary = $2 WHERE item_id = $1', [observed.id, 'changed']);
      await expect(governor.promote(snapshot, 'project_knowledge', signals)).rejects.toThrow(/changed or was deleted/);
      await client.query('UPDATE knowledge_evidence SET summary = $2 WHERE item_id = $1', [observed.id, 'verified']);
      const promoted = await governor.promote(snapshot, 'project_knowledge', signals);
      expect(promoted.retrievalScore).toBeCloseTo(0.6, 6);
      expect(promoted.evidence).toHaveLength(1);
      await expect(governor.promote(snapshot, 'project_knowledge', signals)).rejects.toThrow(/changed or was deleted/);
      await store.deleteItem(observed.id);
      await expect(governor.promote(promoted, 'project_knowledge', signals)).rejects.toThrow(/changed or was deleted/);
      expect(await store.getItem(observed.id, 'p1')).toBeNull();
    } finally {
      client.release();
      await pool.end();
    }
  }, 20_000);
});
