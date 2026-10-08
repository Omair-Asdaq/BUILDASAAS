import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { AXES } from '@buildasaas/concepts';
import type { AxisName, Concept } from '@buildasaas/concepts';
import { PostgresConceptStore, createPool, runMigrations } from './index.js';

const databaseUrl = process.env.DATABASE_URL ?? '';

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

describe.skipIf(databaseUrl === '')('concept <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    await pool.query('TRUNCATE dissent, concept_score, concept CASCADE');
  });

  afterAll(async () => {
    await pool.end();
  });

  it('persists concepts, scores and dissent, returning a ranked list', async () => {
    const store = new PostgresConceptStore(pool);
    await store.saveConcept(concept('c1', 'reporting speed'));
    await store.saveConcept(concept('c2', 'invoice export'));
    await store.saveScore({ conceptId: 'c1', axes: axes(0.5), total: 0.4, weightsVersion: 'c1' });
    await store.saveScore({ conceptId: 'c2', axes: axes(0.8), total: 0.7, weightsVersion: 'c1' });
    await store.saveDissent({
      conceptId: 'c2',
      critic: 'critic:red-team',
      failureModes: ['incumbent bundles'],
      killCriteria: ['CAC > LTV'],
      disconfirmingEvidence: ['<10 paying users'],
    });

    const ranked = await store.listRanked();
    expect(ranked.map((entry) => entry.conceptId)).toEqual(['c2', 'c1']);
    expect(ranked[0]?.total).toBeCloseTo(0.7, 6);
  });
});
