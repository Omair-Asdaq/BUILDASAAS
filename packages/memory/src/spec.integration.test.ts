import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { PostgresSpecStore, createPool, runMigrations } from './index.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
const PRODUCT = 'concept-opp-1';

describe.skipIf(databaseUrl === '')('spec <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    await pool.query('TRUNCATE requirement, metric, pricing_plan, journey, job, persona CASCADE');
  });

  afterAll(async () => {
    await pool.end();
  });

  it('persists personas, jobs and requirements', async () => {
    const store = new PostgresSpecStore(pool);
    const persona = { id: `${PRODUCT}:persona-1`, role: 'operations lead', goals: ['save time'], constraints: [], triggers: ['month end'] };
    await store.savePersona(persona, PRODUCT);
    await store.saveJob({ id: `${PRODUCT}:job-1`, personaId: persona.id, when: 'month end', iWant: 'automate', soICan: 'close on time', successMetric: 'hours saved' });
    await store.saveRequirement({ id: `${PRODUCT}:req-1`, kind: 'functional', statement: 'export runs', priority: 'must', acceptanceCriteria: ['can create'] }, PRODUCT);
    await store.saveRequirement({ id: `${PRODUCT}:nfr-1`, kind: 'nonfunctional', statement: 'p95 < 300ms', priority: 'must', acceptanceCriteria: ['load test'] }, PRODUCT);
    await store.savePricingPlan(PRODUCT, { tiers: [{ id: 'tier-pro', name: 'Pro', priceUsdMonthly: 29, features: ['x'] }] });

    const requirements = await store.listRequirements(PRODUCT);
    expect(requirements.map((requirement) => requirement.id)).toEqual([`${PRODUCT}:nfr-1`, `${PRODUCT}:req-1`]);
    expect(requirements[1]?.acceptanceCriteria).toEqual(['can create']);
  });
});
