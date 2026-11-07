import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createPool, runMigrations } from '@buildasaas/memory';
import type { WebFetcher } from '@buildasaas/research';

import { persistMasterResult, scopeMasterResult } from './persist.js';
import { MasterPipeline } from './pipeline.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
const describeDb = databaseUrl === '' ? describe.skip : describe;

const CATEGORIES = [
  'market',
  'industry',
  'competitor',
  'regulation',
  'community',
  'review',
  'trend',
  'job',
] as const;

const sources = CATEGORIES.map((category, index) => ({
  id: `s${String(index)}`,
  category,
  url: `https://example.com/${category}`,
  reliability: 0.8,
}));

const body = [
  'reporting dashboard is slow and confusing',
  'reporting dashboard is slow for the finance team',
  'invoice export is missing',
  'onboarding requires manual setup',
].join('\n');

const fetcher: WebFetcher = {
  fetch: () => Promise.resolve({ ok: true, status: 200, contentType: 'text/plain', body }),
};

const brief = {
  goal: 'Find underserved B2B finance pain',
  market: 'b2b-finance',
  geography: ['US'],
  timeframe: '12m',
  budgetUsd: 50,
};

interface Counts {
  phase_run: number;
  concept: number;
  requirement: number;
  arch_component: number;
  ver_test_case: number;
  growth_trace_link: number;
}

async function countsFor(
  pool: ReturnType<typeof createPool>,
  runId: string,
  productId: string,
): Promise<Counts> {
  const result = await pool.query<{
    phase_run: string;
    concept: string;
    requirement: string;
    arch_component: string;
    ver_test_case: string;
    growth_trace_link: string;
  }>(
    `SELECT
       (SELECT count(*) FROM phase_run WHERE run_id = $1)::text AS phase_run,
       (SELECT count(*) FROM concept WHERE id LIKE $2)::text AS concept,
       (SELECT count(*) FROM requirement WHERE product_id = $3)::text AS requirement,
       (SELECT count(*) FROM arch_component WHERE product_id = $3)::text AS arch_component,
       (SELECT count(*) FROM ver_test_case WHERE product_id = $3)::text AS ver_test_case,
       (SELECT count(*) FROM growth_trace_link WHERE product_id = $3)::text AS growth_trace_link`,
    [runId, `${runId}:%`, productId],
  );
  const row = result.rows[0];
  return {
    phase_run: Number(row?.phase_run ?? 0),
    concept: Number(row?.concept ?? 0),
    requirement: Number(row?.requirement ?? 0),
    arch_component: Number(row?.arch_component ?? 0),
    ver_test_case: Number(row?.ver_test_case ?? 0),
    growth_trace_link: Number(row?.growth_trace_link ?? 0),
  };
}

describeDb('phase persistence <-> postgres', () => {
  let pool: ReturnType<typeof createPool>;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('scopes every generated id to the run, consistently across derived ids', async () => {
    const result = await new MasterPipeline(fetcher).run({ brief, sources });
    const scoped = scopeMasterResult(result, 'run-scope-test');
    expect(scoped.productId).toBe(`run-scope-test:${result.productId}`);
    expect(scoped.phase3.spec.productId).toBe(scoped.productId);
    expect(scoped.phase3.spec.requirements[0]?.id.startsWith(scoped.productId)).toBe(true);
    expect(scoped.phase2.concepts[0]?.id.startsWith('run-scope-test:')).toBe(true);
    expect(scoped.phase1.opportunities[0]?.id.startsWith('run-scope-test:')).toBe(true);
  });

  it('writes the complete artifact and relational projection, and is idempotent', async () => {
    const result = await new MasterPipeline(fetcher).run({ brief, sources });
    const runId = `phase-persist-${String(Date.now())}`;

    const first = await persistMasterResult(pool, runId, result);
    expect(first.rows.phase_run).toBe(8);
    expect(first.productId).toBe(`${runId}:${result.productId}`);

    const firstCounts = await countsFor(pool, runId, first.productId);
    expect(firstCounts.phase_run).toBe(8);
    expect(firstCounts.concept).toBe(result.phase2.concepts.length);
    expect(firstCounts.requirement).toBe(result.phase3.spec.requirements.length);
    expect(firstCounts.arch_component).toBe(result.phase4.spec.components.length);
    expect(firstCounts.ver_test_case).toBe(result.phase6.testCases.length);
    expect(firstCounts.growth_trace_link).toBe(result.phase8.plan.traceLinks.length);

    // The artifact is complete, not only the normalized projection: fields with no table survive.
    const artifact = await pool.query<{ artifact: { plan: { backlog: unknown[] } } }>(
      `SELECT artifact FROM phase_run WHERE run_id = $1 AND phase = 'phase8'`,
      [runId],
    );
    expect(Array.isArray(artifact.rows[0]?.artifact.plan.backlog)).toBe(true);

    // A redelivered persist is an update, never a duplicate.
    const second = await persistMasterResult(pool, runId, result);
    expect(second.rows.phase_run).toBe(8);
    expect(await countsFor(pool, runId, first.productId)).toEqual(firstCounts);
  }, 60_000);
});
