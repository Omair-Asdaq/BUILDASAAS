import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { MemoryGovernor, PostgresKnowledgeStore, createPool, runMigrations } from './index.js';
import type { Observation, PromotionSignals } from './index.js';

const databaseUrl = process.env.DATABASE_URL ?? '';

function observation(): Observation {
  return {
    kind: 'discovery',
    statement: 'prefer idempotency keys on payment retries',
    topic: 'billing',
    scope: 'project',
    projectId: 'p1',
    confidence: 0.6,
    provenance: {
      source: 'agent:backend',
      date: '2026-01-01T00:00:00.000Z',
      verificationStatus: 'reproduced',
      files: ['packages/billing/retry.ts'],
    },
    evidence: [
      {
        kind: 'test',
        summary: 'billing.test.ts',
        provenance: null,
        trustLabel: 'trusted',
        observedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    at: '2026-01-01T00:00:00.000Z',
  };
}

function signals(): PromotionSignals {
  return {
    independentObservations: 1,
    projects: ['p1'],
    reproducible: true,
    authoritativeSupport: false,
    contradictedByAuthority: false,
  };
}

describe.skipIf(databaseUrl === '')('knowledge <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    // No TRUNCATE: the sibling retention suite runs in parallel against this database and depends on
    // rows in `knowledge_retrieval_log`, which this cascade would delete mid-run. Every assertion
    // below is scoped to this suite's own items instead.
  });

  afterAll(async () => {
    await pool.end();
  });

  it('round-trips promote -> retrieve -> feedback -> maintain', async () => {
    const store = new PostgresKnowledgeStore(pool);
    const governor = new MemoryGovernor({ store });

    const observed = await governor.observe(observation());
    const promoted = await governor.promote(observed, 'project_knowledge', signals());
    expect(promoted.status).toBe('project_knowledge');

    const loaded = await store.getItem(observed.id);
    expect(loaded).toMatchObject({ statement: 'prefer idempotency keys on payment retries' });
    expect(loaded?.evidence).toHaveLength(1);

    // R62 — the read is project-scoped, so it names the project the observation belongs to.
    const context = await governor.retrieve({ task: 'design payment retries', role: 'coding', projectId: 'p1' });
    expect(context.items.length).toBeGreaterThan(0);

    const updates = await governor.feedback([observed.id], { success: true });
    expect(updates.find((update) => update.itemId === observed.id)?.delta).toBeGreaterThan(0);

    const report = await governor.maintain();
    expect(report.items.length).toBeGreaterThan(0);
  });

  it('records a contradiction', async () => {
    const store = new PostgresKnowledgeStore(pool);
    const governor = new MemoryGovernor({ store });
    const a = await governor.observe({ ...observation(), statement: 'cache everything', topic: 'perf' });
    const b = await governor.observe({ ...observation(), statement: 'cache nothing', topic: 'perf' });

    await governor.contradict(a, b, {
      conditions: { a: 'read-heavy', b: 'write-heavy' },
      rationale: 'workload-dependent',
      at: '2026-02-01T00:00:00.000Z',
    });

    // Scoped to the pair this test created. `listContradictions` is deliberately unfiltered, so a
    // global length assertion would depend on no sibling suite or earlier run having left a row.
    const contradictions = await store.listContradictions();
    expect(
      contradictions.some(
        (entry) => JSON.stringify(entry).includes(a.id) && JSON.stringify(entry).includes(b.id),
      ),
    ).toBe(true);
  });
});
