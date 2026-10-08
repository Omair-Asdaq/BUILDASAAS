import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { PostgresPhaseStore, createPool, runMigrations } from './index.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
const PRODUCT = 'concept-opp-1';

describe.skipIf(databaseUrl === '')('phases 4-8 <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    await pool.query(
      'TRUNCATE arch_component, arch_api, arch_data_table, impl_build_item, impl_migration, ver_test_case, ver_defect, ver_review, ops_release, ops_health_check, ops_runbook, growth_experiment, growth_trace_link, growth_portfolio CASCADE',
    );
  });

  afterAll(async () => {
    await pool.end();
  });

  it('persists architecture, operations and growth artifacts', async () => {
    const store = new PostgresPhaseStore(pool);

    await store.saveComponent(PRODUCT, {
      id: 'comp:api',
      name: 'API service',
      responsibility: 'requests',
      requirementIds: ['req-1'],
      dependsOn: [],
    });
    await store.saveApiContract({ id: 'api:create-export', componentId: 'comp:api', method: 'POST', path: '/exports', authz: 'role:operator' });
    expect(await store.listApiContracts('comp:api')).toHaveLength(1);

    await store.saveRelease(PRODUCT, {
      id: 'release:1',
      strategy: 'canary',
      rollback: 'rollout undo',
      steps: [{ order: 1, name: 'deploy canary', healthGate: 'error-rate < 1%' }],
    });
    await store.saveRunbook(PRODUCT, { id: 'rb:incident', trigger: 'error-rate alert', steps: ['correlate', 'mitigate'] });
    await store.saveExperiment(PRODUCT, {
      id: 'exp:onboarding',
      hypothesis: 'shortcut lifts activation',
      variantA: 'current',
      variantB: 'shortcut',
      metricId: 'activation',
      holdoutPercent: 10,
    });

    await store.saveTraceLinks(PRODUCT, [
      { fromType: 'requirement', fromId: 'requirement:req-1', toType: 'component', toId: 'component:req-1', relation: 'implemented_by' },
      { fromType: 'component', fromId: 'component:req-1', toType: 'test_case', toId: 'test_case:req-1', relation: 'verified_by' },
    ]);
    const links = await store.listTraceLinks(PRODUCT);
    expect(links).toHaveLength(2);
    expect(links.map((link) => link.relation).sort()).toEqual(['implemented_by', 'verified_by']);
  });
});
