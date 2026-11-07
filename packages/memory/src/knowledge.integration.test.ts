import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';

import { MemoryGovernor, PostgresKnowledgeStore, createPool, runMigrations } from './index.js';
import type { Observation, PromotionSignals } from './index.js';
import { describeDb, databaseUrl } from './test-gate.js';

/**
 * Namespaced by a unique topic and project id, with no TRUNCATE: a sibling gated suite runs in
 * parallel against this database, so every assertion is scoped to this suite's own items rather than
 * to a global row count.
 */
const SUITE = `knowledge-${Date.now()}`;
const PROJECT = `${SUITE}-p1`;

function observation(): Observation {
  return {
    kind: 'discovery',
    statement: `${SUITE} prefer idempotency keys on payment retries`,
    topic: SUITE,
    scope: 'project',
    projectId: PROJECT,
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
    projects: [PROJECT],
    reproducible: true,
    authoritativeSupport: false,
    contradictedByAuthority: false,
  };
}

describeDb('knowledge <-> postgres integration', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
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

    // R62 — the single-row read is project-scoped, so it names the project the item belongs to.
    const loaded = await store.getItem(observed.id, PROJECT);
    expect(loaded).toMatchObject({ statement: `${SUITE} prefer idempotency keys on payment retries` });
    expect(loaded?.evidence).toHaveLength(1);

    const context = await governor.retrieve({ task: `${SUITE}-task`, role: 'coding', projectId: PROJECT });
    expect(context.items.length).toBeGreaterThan(0);

    const updates = await governor.feedback([observed.id], { success: true });
    expect(updates.find((update) => update.itemId === observed.id)?.delta).toBeGreaterThan(0);

    const report = await governor.maintain();
    expect(report.items.some((item) => item.id === observed.id)).toBe(true);
    // Five DB round-trips on a shared Postgres under a fully parallel `pnpm verify`: the 5 s default
    // is a scheduler measurement, not a behaviour one.
  }, 30_000);

  it('stores an item vector and uses it for a project-scoped retrieval', async () => {
    const embedder = {
      model: 'test-embed',
      dimensions: 1536,
      embed: () => {
        const vector = new Array<number>(1536).fill(0);
        vector[0] = 1;
        return Promise.resolve(vector);
      },
    };
    const store = new PostgresKnowledgeStore(pool, { embedder });
    const governor = new MemoryGovernor({ store, embedder });
    const observed = await governor.observe({
      ...observation(),
      statement: `${SUITE} semantic retrieval item`,
      topic: `${SUITE}-vector`,
    });

    const vectors = await store.vectorsFor([observed.id], embedder.model);
    expect(vectors.get(observed.id)).toHaveLength(1536);

    const scoped = await governor.retrieve({
      task: 'unrelated words',
      role: 'coding',
      projectId: PROJECT,
      maxItems: 100,
    });
    expect(scoped.items.some((entry) => entry.item.id === observed.id)).toBe(true);

    // R62 still governs the read: an unscoped retrieval cannot be served a project item merely
    // because a vector exists for it.
    const unscoped = await governor.retrieve({
      task: 'unrelated words',
      role: 'coding',
      maxItems: 100,
    });
    expect(unscoped.items.some((entry) => entry.item.id === observed.id)).toBe(false);
  }, 30_000);

  it('stores 384-dimension local-model vectors in their own table', async () => {
    const embedder = {
      model: 'Xenova/all-MiniLM-L6-v2',
      dimensions: 384,
      embed: () => {
        const vector = new Array<number>(384).fill(0);
        vector[0] = 1;
        return Promise.resolve(vector);
      },
    };
    const store = new PostgresKnowledgeStore(pool, { embedder });
    const governor = new MemoryGovernor({ store, embedder });
    const observed = await governor.observe({
      ...observation(),
      statement: `${SUITE} local semantic item`,
      topic: `${SUITE}-local-vector`,
    });
    const vectors = await store.vectorsFor([observed.id], embedder.model, 384);
    expect(vectors.get(observed.id)).toHaveLength(384);

    const scoped = await governor.retrieve({
      task: 'unrelated words',
      role: 'coding',
      projectId: PROJECT,
      maxItems: 100,
    });
    expect(scoped.items.some((entry) => entry.item.id === observed.id)).toBe(true);
  }, 30_000);

  it('records a contradiction', async () => {
    const store = new PostgresKnowledgeStore(pool);
    const governor = new MemoryGovernor({ store });
    const a = await governor.observe({ ...observation(), statement: `${SUITE} cache everything`, topic: `${SUITE}-perf` });
    const b = await governor.observe({ ...observation(), statement: `${SUITE} cache nothing`, topic: `${SUITE}-perf` });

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
  }, 30_000);
});
