import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { PostgresResearchStore, createPool, runMigrations } from './index.js';

const databaseUrl = process.env.DATABASE_URL ?? '';

describe.skipIf(databaseUrl === '')('research <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    await pool.query('TRUNCATE evidence_bundle, signal, opportunity, problem, raw_doc, source CASCADE');
  });

  afterAll(async () => {
    await pool.end();
  });

  it('persists Phase 1 outputs and returns opportunities ranked by score', async () => {
    const store = new PostgresResearchStore(pool);
    await store.saveSource({ id: 's1', category: 'review', url: 'https://example.com', reliability: 0.8 });
    await store.saveRawDoc({ id: '11111111-1111-1111-1111-111111111111', sourceId: 's1', url: 'https://example.com', contentHash: 'h1', content: 'slow export', fetchedAt: Date.now() });
    await store.saveProblem({ id: 'problem-1', summary: 'slow export', frequency: 3, severity: 0.6, embedding: [0.1, 0.2], evidenceRefs: ['11111111-1111-1111-1111-111111111111'] });
    await store.saveSignal({ problemId: 'problem-1', axes: { demand: 1, trendVelocity: 1, willingnessToPay: 0.6, incumbencyWeakness: 0.6 }, score: 0.82, rubricVersion: 'r1' });
    await store.saveOpportunity({ id: 'opp-problem-1', title: 'slow export', problemIds: ['problem-1'], score: 0.82, evidenceRefs: ['11111111-1111-1111-1111-111111111111'] });
    await store.saveOpportunity({ id: 'opp-problem-2', title: 'manual invoicing', problemIds: ['problem-2'], score: 0.55, evidenceRefs: [] });
    await store.saveEvidenceBundle({ opportunityId: 'opp-problem-1', claims: [{ claim: 'slow export', sourceRefs: ['11111111-1111-1111-1111-111111111111'] }] });

    const ranked = await store.listOpportunities();
    expect(ranked.map((opportunity) => opportunity.id)).toEqual(['opp-problem-1', 'opp-problem-2']);
    expect(ranked[0]?.score).toBeCloseTo(0.82, 6);
    expect(ranked[0]?.evidenceRefs).toHaveLength(1);
  });
});
