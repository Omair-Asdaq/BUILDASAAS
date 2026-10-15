import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { PostgresPhaseStore, createPool, runMigrations } from './index.js';
import { describeDb, databaseUrl } from './test-gate.js';

/** Unique per run, and nothing is truncated: a sibling gated suite shares this database, so every id
 * and the product id are namespaced and each assertion is scoped to this run's own rows. */
const SUITE = `phases-${Date.now()}`;
const PRODUCT = `${SUITE}-product`;

describeDb('phases 4-8 <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('persists architecture, operations and growth artifacts', async () => {
    const store = new PostgresPhaseStore(pool);

    await store.saveComponent(PRODUCT, {
      id: `${SUITE}:comp:api`,
      name: 'API service',
      responsibility: 'requests',
      requirementIds: ['req-1'],
      dependsOn: [],
    });
    await store.saveApiContract({
      id: `${SUITE}:api:create-export`,
      componentId: `${SUITE}:comp:api`,
      method: 'POST',
      path: '/exports',
      authz: 'role:operator',
    });
    expect(await store.listApiContracts(`${SUITE}:comp:api`)).toHaveLength(1);

    await store.saveRelease(PRODUCT, {
      id: `${SUITE}:release:1`,
      strategy: 'canary',
      rollback: 'rollout undo',
      steps: [{ order: 1, name: 'deploy canary', healthGate: 'error-rate < 1%' }],
    });
    await store.saveRunbook(PRODUCT, {
      id: `${SUITE}:rb:incident`,
      trigger: 'error-rate alert',
      steps: ['correlate', 'mitigate'],
    });
    await store.saveExperiment(PRODUCT, {
      id: `${SUITE}:exp:onboarding`,
      hypothesis: 'shortcut lifts activation',
      variantA: 'current',
      variantB: 'shortcut',
      metricId: 'activation',
      holdoutPercent: 10,
    });

    await store.saveTraceLinks(PRODUCT, [
      { fromType: 'requirement', fromId: `${SUITE}:requirement:req-1`, toType: 'component', toId: `${SUITE}:component:req-1`, relation: 'implemented_by' },
      { fromType: 'component', fromId: `${SUITE}:component:req-1`, toType: 'test_case', toId: `${SUITE}:test_case:req-1`, relation: 'verified_by' },
    ]);
    const links = await store.listTraceLinks(PRODUCT);
    expect(links).toHaveLength(2);
    expect(links.map((link) => link.relation).sort()).toEqual(['implemented_by', 'verified_by']);
  });
});
