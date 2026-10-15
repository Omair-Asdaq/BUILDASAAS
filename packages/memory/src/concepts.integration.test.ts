import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { AXES } from '@buildasaas/concepts';
import type { AxisName, Concept } from '@buildasaas/concepts';
import { PostgresConceptStore, createPool, runMigrations } from './index.js';
import { describeDb, databaseUrl } from './test-gate.js';

/** Unique per run, and never truncated: a sibling suite shares this database and its rows must survive. */
const SUITE = `concept-${Date.now()}`;
const C1 = `${SUITE}-c1`;
const C2 = `${SUITE}-c2`;

function axes(value: number): Record<AxisName, number> {
  const result: Partial<Record<AxisName, number>> = {};
  for (const axis of AXES) {
    result[axis] = value;
  }
  return result as Record<AxisName, number>;
}

function concept(id: string, title: string): Concept {
  return {
    id,
    opportunityId: `opp-${id}`,
    title,
    valueProp: 'x',
    whyNow: 'y',
    user: 'ops lead',
    problemIds: ['p1'],
    tamUsd: 2_000_000,
    status: 'candidate',
  };
}

describeDb('concept <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('persists concepts, scores and dissent, returning a ranked list', async () => {
    const store = new PostgresConceptStore(pool);
    await store.saveConcept(concept(C1, 'reporting speed'));
    await store.saveConcept(concept(C2, 'invoice export'));
    await store.saveScore({ conceptId: C1, axes: axes(0.5), total: 0.4, weightsVersion: 'c1' });
    await store.saveScore({ conceptId: C2, axes: axes(0.8), total: 0.7, weightsVersion: 'c1' });
    await store.saveDissent({
      conceptId: C2,
      critic: 'critic:red-team',
      failureModes: ['incumbent bundles'],
      killCriteria: ['CAC > LTV'],
      disconfirmingEvidence: ['<10 paying users'],
    });

    // The list is a global ranking over a shared table, so scope it to this run's own concepts before
    // asserting order — a global top-2 assertion would depend on every other suite's rows.
    const ranked = (await store.listRanked(1000)).filter((entry) => entry.conceptId.startsWith(SUITE));
    expect(ranked.map((entry) => entry.conceptId)).toEqual([C2, C1]);
    expect(ranked[0]?.total).toBeCloseTo(0.7, 6);
  });
});
