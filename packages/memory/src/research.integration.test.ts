import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { PostgresResearchStore, createPool, runMigrations } from './index.js';
import { describeDb, databaseUrl } from './test-gate.js';

/** Unique per run, no TRUNCATE: the ids (and the content hash, which is UNIQUE) are namespaced so a
 * parallel sibling suite's rows are neither destroyed nor mistaken for this suite's. */
const SUITE = `research-${Date.now()}`;
const SOURCE_ID = `${SUITE}-s1`;
const RAW_DOC_ID = randomUUID();
const HASH = `${SUITE}-h1`;
const PROBLEM_ID = `${SUITE}-problem-1`;
const OPP1 = `${SUITE}-opp-problem-1`;
const OPP2 = `${SUITE}-opp-problem-2`;

describeDb('research <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('persists Phase 1 outputs and returns opportunities ranked by score', async () => {
    const store = new PostgresResearchStore(pool);
    await store.saveSource({ id: SOURCE_ID, category: 'review', url: 'https://example.com', reliability: 0.8 });
    await store.saveRawDoc({ id: RAW_DOC_ID, sourceId: SOURCE_ID, url: 'https://example.com', contentHash: HASH, content: 'slow export', fetchedAt: Date.now() });
    await store.saveProblem({ id: PROBLEM_ID, summary: 'slow export', frequency: 3, severity: 0.6, embedding: [0.1, 0.2], evidenceRefs: [RAW_DOC_ID] });
    await store.saveSignal({ problemId: PROBLEM_ID, axes: { demand: 1, trendVelocity: 1, willingnessToPay: 0.6, incumbencyWeakness: 0.6 }, score: 0.82, rubricVersion: 'r1' });
    await store.saveOpportunity({ id: OPP1, title: 'slow export', problemIds: [PROBLEM_ID], score: 0.82, evidenceRefs: [RAW_DOC_ID] });
    await store.saveOpportunity({ id: OPP2, title: 'manual invoicing', problemIds: [`${SUITE}-problem-2`], score: 0.55, evidenceRefs: [] });
    await store.saveEvidenceBundle({ opportunityId: OPP1, claims: [{ claim: 'slow export', sourceRefs: [RAW_DOC_ID] }] });

    // `listOpportunities` ranks across the whole shared table, so scope the assertion to our ids.
    const ranked = (await store.listOpportunities(1000)).filter((opportunity) => opportunity.id.startsWith(SUITE));
    expect(ranked.map((opportunity) => opportunity.id)).toEqual([OPP1, OPP2]);
    expect(ranked[0]?.score).toBeCloseTo(0.82, 6);
    expect(ranked[0]?.evidenceRefs).toHaveLength(1);
  });
});
