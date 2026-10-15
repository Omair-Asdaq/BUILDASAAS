import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { PostgresSpecStore, createPool, runMigrations } from './index.js';
import { describeDb, databaseUrl } from './test-gate.js';

/** Unique per run, and no TRUNCATE: a sibling gated suite shares this database, so the product id and
 * every row id are namespaced and reads are scoped by the product id. */
const SUITE = `spec-${Date.now()}`;
const PRODUCT = `${SUITE}-product`;

describeDb('spec <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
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
