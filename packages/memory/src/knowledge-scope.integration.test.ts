import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';

import {
  MemoryGovernor,
  PostgresKnowledgeStore,
  PostgresMemoryStore,
  VECTOR_DIMS,
  createPool,
  runMigrations,
} from './index.js';
import type { KnowledgeItem, Observation, PromotionSignals } from './index.js';
import { describeDb, databaseUrl } from './test-gate.js';

/**
 * R62 — a project-scoped read returns only rows that belong to that project or to everyone. Every row
 * this suite writes is namespaced by a unique topic and project id, and no shared table is truncated:
 * a sibling suite runs in parallel against this same database, so assertions are scoped to this
 * suite's own ids.
 */
const SUITE = `r62-${Date.now()}`;
const PROJECT_A = `${SUITE}-a`;
const PROJECT_B = `${SUITE}-b`;

function observation(overrides: Partial<Observation> = {}): Observation {
  return {
    kind: 'discovery',
    statement: `${SUITE} statement`,
    topic: SUITE,
    scope: 'project',
    provenance: {
      source: 'suite:r62',
      date: '2026-01-01T00:00:00.000Z',
      verificationStatus: 'reproduced',
    },
    confidence: 0.6,
    at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const SIGNALS: PromotionSignals = {
  independentObservations: 1,
  projects: [],
  reproducible: true,
  authoritativeSupport: false,
  contradictedByAuthority: false,
};

/** The default budget is deliberately small; these reads assert membership, not ranking. */
const UNCAPPED = { maxItems: 500, maxChars: 1_000_000 } as const;

describeDb('knowledge project scope (R62) <-> postgres integration', () => {
  let pool: Pool;
  let store: PostgresKnowledgeStore;
  let governor: MemoryGovernor;
  let projectA: KnowledgeItem;
  let projectB: KnowledgeItem;
  let shared: KnowledgeItem;
  let unattributed: KnowledgeItem;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    store = new PostgresKnowledgeStore(pool);
    governor = new MemoryGovernor({ store });

    const observedA = await governor.observe(observation({ statement: `${SUITE} only for A`, projectId: PROJECT_A }));
    projectA = await governor.promote(observedA, 'project_knowledge', SIGNALS);

    const observedB = await governor.observe(observation({ statement: `${SUITE} only for B`, projectId: PROJECT_B }));
    projectB = await governor.promote(observedB, 'project_knowledge', SIGNALS);

    // A working-layer row with no project id at all: visible to no scoped caller.
    unattributed = await governor.observe(observation({ statement: `${SUITE} unowned` }));

    // A reusable observation promoted twice lands on the global layer — "everyone's".
    const seeded = await governor.observe(
      observation({ statement: `${SUITE} shared rule`, scope: 'reusable', projectId: PROJECT_A }),
    );
    const projectKnowledge = await governor.promote(seeded, 'project_knowledge', SIGNALS);
    shared = await governor.promote(projectKnowledge, 'global_candidate', SIGNALS);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('never serves one project knowledge to another', async () => {
    const contextA = await governor.retrieve({ task: `${SUITE}-task-a`, projectId: PROJECT_A, ...UNCAPPED });
    const idsA = contextA.items.map((entry) => entry.item.id);

    expect(idsA).toContain(projectA.id);
    expect(idsA).not.toContain(projectB.id);
  });

  it('does not update another project when retrievals and feedback interleave', async () => {
    await store.saveItem({ ...projectA, retrievalScore: 0.5 });
    await store.saveItem({ ...projectB, retrievalScore: 0.5 });
    const contextA = await governor.retrieve({ task: `${SUITE}-feedback-a`, projectId: PROJECT_A, ...UNCAPPED });
    const contextB = await governor.retrieve({ task: `${SUITE}-feedback-b`, projectId: PROJECT_B, ...UNCAPPED });
    expect(contextA.items.map((entry) => entry.item.id)).toContain(projectA.id);
    expect(contextB.items.map((entry) => entry.item.id)).toContain(projectB.id);

    await governor.feedback([projectA.id], { success: true });
    expect((await store.getItem(projectA.id, PROJECT_A))?.retrievalScore).toBeCloseTo(0.6, 6);
    expect((await store.getItem(projectB.id, PROJECT_B))?.retrievalScore).toBeCloseTo(0.5, 6);
  });

  it('serves the shared layer to every project', async () => {
    const contextB = await governor.retrieve({ task: `${SUITE}-task-b`, projectId: PROJECT_B, ...UNCAPPED });
    const idsB = contextB.items.map((entry) => entry.item.id);

    expect(idsB).toContain(shared.id);
    expect(idsB).toContain(projectB.id);
    expect(idsB).not.toContain(projectA.id);
  });

  it('never serves an unattributed row to a project-scoped caller', async () => {
    const contextA = await governor.retrieve({ task: `${SUITE}-task-a2`, projectId: PROJECT_A, ...UNCAPPED });
    const idsA = contextA.items.map((entry) => entry.item.id);
    // Precondition: the read returned this project's own row, so the exclusion below is not vacuous.
    expect(idsA).toContain(projectA.id);
    expect(idsA).not.toContain(unattributed.id);
  });

  it('fails closed: an unscoped read returns only global/external rows', async () => {
    const context = await governor.retrieve({ task: `${SUITE}-task-none`, ...UNCAPPED });
    const ids = context.items.map((entry) => entry.item.id);

    // Precondition: the unscoped read still returns the shared layer, so "every row is shared" is a
    // real property of a non-empty result and not vacuously true of an empty one.
    expect(ids).toContain(shared.id);
    expect(context.items.every((entry) => entry.item.layer === 'global' || entry.item.layer === 'external')).toBe(
      true,
    );
    expect(ids).not.toContain(projectA.id);
    expect(ids).not.toContain(projectB.id);
    expect(ids).not.toContain(unattributed.id);

    const unscoped = await store.scopedItems();
    expect(unscoped.map((item) => item.id)).toContain(shared.id);
    expect(unscoped.every((item) => item.layer === 'global' || item.layer === 'external')).toBe(true);
  });

  it('keeps a retrieval score and scope that feedback wrote during a maintenance sweep', async () => {
    // A task-scope row: 14-day staleness horizon, so this sweep changes it.
    const aged = await governor.observe(
      observation({ statement: `${SUITE} aged row`, scope: 'task', projectId: PROJECT_A }),
    );

    // The interleave: a concurrent `feedback()` write lands after the sweep has read the corpus and
    // before it writes its changed row back.
    class InterleavedStore extends PostgresKnowledgeStore {
      private injected = false;

      override async allItems(): Promise<KnowledgeItem[]> {
        const snapshot = await super.allItems();
        if (!this.injected) {
          this.injected = true;
          const row = snapshot.find((entry) => entry.id === aged.id);
          if (row === undefined) {
            throw new Error('the aged observation was not persisted');
          }
          await this.saveItem({ ...row, retrievalScore: 0.6, scope: 'reusable' });
        }
        return snapshot;
      }
    }

    const sweep = new MemoryGovernor({
      store: new InterleavedStore(pool),
      now: () => Date.parse('2026-03-01T00:00:00.000Z'),
    });
    await sweep.maintain();

    const after = await store.getItem(aged.id, PROJECT_A);
    expect(after?.stale).toBe(true);
    // Targeted columns only: `retrieval_score` and `scope` stay with the writer that owns them.
    expect(after?.retrievalScore).toBeCloseTo(0.6, 6);
    expect(after?.scope).toBe('reusable');
  });

  it('scopes the flat memory reads to their project', async () => {
    const memoryStore = new PostgresMemoryStore(pool);
    const vector = Array.from({ length: VECTOR_DIMS }, (_, index) => (index === 0 ? 1 : 0));

    const mine = await memoryStore.remember({
      kind: 'semantic',
      summary: `${SUITE} A memory`,
      trustLabel: 'trusted',
      projectId: PROJECT_A,
      embedding: vector,
      embeddingModel: 'suite',
    });
    const theirs = await memoryStore.remember({
      kind: 'semantic',
      summary: `${SUITE} B memory`,
      trustLabel: 'trusted',
      projectId: PROJECT_B,
      embedding: vector,
      embeddingModel: 'suite',
    });

    const recentA = (await memoryStore.recent(200, PROJECT_A)).map((row) => row.id);
    expect(recentA).toContain(mine.id);
    expect(recentA).not.toContain(theirs.id);

    const searched = (await memoryStore.search(vector, 200, PROJECT_A)).map((row) => row.id);
    expect(searched).toContain(mine.id);
    expect(searched).not.toContain(theirs.id);

    // Fail closed: an unscoped read is not served another project's rows.
    expect((await memoryStore.recent(200)).map((row) => row.id)).not.toContain(mine.id);
  });
});
