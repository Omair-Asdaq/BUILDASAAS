import { describe, expect, it, vi } from 'vitest';

import { ApprovalGate } from '@buildasaas/approvals';

import { InMemoryKnowledgeStore, MemoryGovernor } from './index.js';
import type { KnowledgeItem, Observation, PromotionSignals, Provenance } from './index.js';

function prov(overrides: Partial<Provenance> = {}): Provenance {
  return { source: 'agent:backend', date: '2026-01-01T00:00:00.000Z', verificationStatus: 'reproduced', ...overrides };
}

function observation(overrides: Partial<Observation> = {}): Observation {
  return {
    kind: 'discovery',
    statement: 'prefer idempotency keys on payment retries',
    topic: 'billing',
    scope: 'project',
    projectId: 'p1',
    provenance: prov(),
    at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function signals(overrides: Partial<PromotionSignals> = {}): PromotionSignals {
  return {
    independentObservations: 0,
    projects: [],
    reproducible: false,
    authoritativeSupport: false,
    contradictedByAuthority: false,
    ...overrides,
  };
}

const strong = (): PromotionSignals =>
  signals({ reproducible: true, independentObservations: 2, projects: ['p1', 'p2'] });

describe('MemoryGovernor.observe', () => {
  it('begins at evidence and persists only when worth it', async () => {
    const store = new InMemoryKnowledgeStore();
    const governor = new MemoryGovernor({ store });

    const routine = await governor.observe(observation({ kind: 'routine', statement: 'ran the suite' }));
    expect(routine.status).toBe('evidence');
    expect(await store.allItems()).toHaveLength(0);

    await governor.observe(observation({ kind: 'failure', statement: 'the retry loop duplicates charges' }));
    expect(await store.allItems()).toHaveLength(1);
  });

  it('drops a transient-noise failure', async () => {
    const store = new InMemoryKnowledgeStore();
    const governor = new MemoryGovernor({ store });
    await governor.observe(observation({ kind: 'failure', statement: 'SyntaxError: unexpected token }' }));
    expect(await store.allItems()).toHaveLength(0);
  });
});

describe('MemoryGovernor.promote', () => {
  it('does not overwrite feedback that arrived after the promotion snapshot', async () => {
    const store = new InMemoryKnowledgeStore();
    const governor = new MemoryGovernor({ store });
    const observed = await governor.observe(observation({ confidence: 0.6, evidence: [{
      kind: 'test', summary: 'verified', provenance: null, trustLabel: 'trusted',
      observedAt: '2026-01-01T00:00:00.000Z',
    }] }));
    await store.saveItem({ ...observed, retrievalScore: 0.5 });
    const snapshot = (await store.getItem(observed.id, 'p1'))!;
    await governor.feedback([observed.id], { success: true });

    const promoted = await governor.promote(snapshot, 'project_knowledge', signals());

    expect((await store.getItem(observed.id, 'p1'))?.retrievalScore).toBeCloseTo(0.6, 6);
    expect(promoted.retrievalScore).toBeCloseTo(0.6, 6);
  });

  it('refuses to promote a deleted or already changed item', async () => {
    const store = new InMemoryKnowledgeStore();
    const governor = new MemoryGovernor({ store });
    const observed = await governor.observe(observation({ confidence: 0.6, evidence: [{
      kind: 'test', summary: 'verified', provenance: null, trustLabel: 'trusted',
      observedAt: '2026-01-01T00:00:00.000Z',
    }] }));
    await governor.promote(observed, 'project_knowledge', signals());
    await expect(governor.promote(observed, 'project_knowledge', signals())).rejects.toThrow(/changed or was deleted/);
    await store.deleteItem(observed.id);
    await expect(governor.promote(observed, 'project_knowledge', signals())).rejects.toThrow(/changed or was deleted/);
    expect(await store.getItem(observed.id, 'p1')).toBeNull();
  });

  it('promotes a corroborated project item', async () => {
    const store = new InMemoryKnowledgeStore();
    const governor = new MemoryGovernor({ store });
    const observed = await governor.observe(observation({ confidence: 0.6, evidence: [{
      kind: 'test',
      summary: 'e2e',
      provenance: null,
      trustLabel: 'trusted',
      observedAt: '2026-01-01T00:00:00.000Z',
    }] }));

    const promoted = await governor.promote(observed, 'project_knowledge', signals());
    expect(promoted.status).toBe('project_knowledge');
    expect(promoted.layer).toBe('project');
    // R62 — the single-row read is project-scoped, so it names the project the item belongs to.
    expect((await store.getItem(observed.id, 'p1'))?.status).toBe('project_knowledge');
  });

  /** Rule 4: project knowledge → global candidate (step 1), which never raises an approval. */
  async function toCandidate(governor: MemoryGovernor): Promise<KnowledgeItem> {
    const observed = await governor.observe(observation({ scope: 'reusable', confidence: 0.9 }));
    const project = await governor.promote(observed, 'project_knowledge', signals());
    return governor.promote(project, 'global_candidate', signals({ reproducible: true }));
  }

  it('refuses a global candidate when its reusable scope changed after evaluation input was read', async () => {
    const store = new InMemoryKnowledgeStore();
    const governor = new MemoryGovernor({ store });
    const observed = await governor.observe(observation({ scope: 'reusable', confidence: 0.9 }));
    const project = await governor.promote(observed, 'project_knowledge', signals());
    await store.saveItem({ ...project, scope: 'project' });

    await expect(governor.promote(project, 'global_candidate', signals({ reproducible: true })))
      .rejects.toThrow(/changed or was deleted/);
    expect((await store.getItem(project.id, 'p1'))?.status).toBe('project_knowledge');
  });

  it('refuses an approved promotion when its provenance changed while approval was pending', async () => {
    const store = new InMemoryKnowledgeStore();
    const gate = new ApprovalGate();
    const governor = new MemoryGovernor({ store, approvals: gate });
    const candidate = await toCandidate(governor);
    const pending = governor.promote(candidate, 'global_knowledge', strong());
    const request = gate.pendingRequests()[0];
    if (request === undefined) throw new Error('expected a pending approval');
    await store.saveItem({ ...candidate, provenance: { ...candidate.provenance, source: 'changed' } });
    // Also mutate the caller-owned object: it must not change the snapshot awaiting approval.
    candidate.provenance.source = 'changed';
    gate.decide(request.id, { actor: 'alice', outcome: 'approved', rationale: 'fixture' });

    await expect(pending).rejects.toThrow(/changed or was deleted/);
    expect((await store.getItem(candidate.id))?.status).toBe('global_candidate');
  });

  it('makes a global candidate without raising an approval', async () => {
    const gate = new ApprovalGate();
    const governor = new MemoryGovernor({ store: new InMemoryKnowledgeStore(), approvals: gate });

    const candidate = await toCandidate(governor);
    expect(candidate.status).toBe('global_candidate');
    expect(candidate.layer).toBe('global');
    expect(gate.pendingRequests()).toHaveLength(0);
  });

  it('never escalates a candidate request to global knowledge (B1)', async () => {
    const gate = new ApprovalGate();
    const governor = new MemoryGovernor({ store: new InMemoryKnowledgeStore(), approvals: gate });
    const candidate = await toCandidate(governor);

    // Even given overwhelming evidence, requesting the candidate stage stays at the candidate stage.
    const again = await governor.promote(candidate, 'global_candidate', strong());
    expect(again.status).toBe('global_candidate');
    expect(gate.pendingRequests()).toHaveLength(0);
  });

  it('requires approval to move a candidate to global knowledge', async () => {
    const gate = new ApprovalGate();
    const governor = new MemoryGovernor({ store: new InMemoryKnowledgeStore(), approvals: gate });
    const candidate = await toCandidate(governor);

    const pending = governor.promote(candidate, 'global_knowledge', strong());
    const request = gate.pendingRequests()[0];
    if (request === undefined) {
      throw new Error('expected a pending approval');
    }
    gate.decide(request.id, { actor: 'alice', outcome: 'approved', rationale: 'broadly useful' });

    const promoted = await pending;
    expect(promoted.status).toBe('global_knowledge');
    expect(promoted.layer).toBe('global');
  });

  it('stays a candidate when the approval is denied', async () => {
    const gate = new ApprovalGate();
    const governor = new MemoryGovernor({ store: new InMemoryKnowledgeStore(), approvals: gate });
    const candidate = await toCandidate(governor);

    const pending = governor.promote(candidate, 'global_knowledge', strong());
    const request = gate.pendingRequests()[0];
    if (request === undefined) {
      throw new Error('expected a pending approval');
    }
    gate.decide(request.id, { actor: 'bob', outcome: 'denied', rationale: 'too broad' });

    expect((await pending).status).toBe('global_candidate');
  });

  it('denies global promotion when no approval gate is configured', async () => {
    const governor = new MemoryGovernor({ store: new InMemoryKnowledgeStore() });
    const candidate = await toCandidate(governor);
    const global = await governor.promote(candidate, 'global_knowledge', strong());
    expect(global.status).toBe('global_candidate');
  });

  it('lands on global_candidate with only one project of evidence', async () => {
    const governor = new MemoryGovernor({ store: new InMemoryKnowledgeStore() });
    const candidate = await toCandidate(governor);
    const global = await governor.promote(
      candidate,
      'global_knowledge',
      signals({ reproducible: true, independentObservations: 2, projects: ['p1'] }),
    );
    expect(global.status).toBe('global_candidate');
  });
});

describe('MemoryGovernor round trip', () => {
  it('preserves both concurrent feedback updates on the same item', async () => {
    const store = new InMemoryKnowledgeStore();
    const governor = new MemoryGovernor({ store });
    const item = await governor.observe(observation({ projectId: 'p1' }));
    await store.saveItem({ ...item, retrievalScore: 0.5 });

    await Promise.all([
      governor.feedback([item.id], { success: true }),
      governor.feedback([item.id], { success: true }),
    ]);

    expect((await store.getItem(item.id, 'p1'))?.retrievalScore).toBeCloseTo(0.7, 6);
  });

  it('does not apply one project’s feedback to a different project’s later retrieval', async () => {
    const store = new InMemoryKnowledgeStore();
    const governor = new MemoryGovernor({ store });
    const observedA = await governor.observe(observation({ projectId: 'p1', statement: 'project one retry lesson' }));
    const observedB = await governor.observe(observation({ projectId: 'p2', statement: 'project two retry lesson' }));
    const a = await governor.promote(observedA, 'project_knowledge', signals());
    const b = await governor.promote(observedB, 'project_knowledge', signals());
    await store.saveItem({ ...a, retrievalScore: 0.5 });
    await store.saveItem({ ...b, retrievalScore: 0.5 });

    const contextA = await governor.retrieve({ task: 'retry one', projectId: 'p1' });
    const contextB = await governor.retrieve({ task: 'retry two', projectId: 'p2' });
    expect(contextA.items.map((entry) => entry.item.id)).toContain(a.id);
    expect(contextB.items.map((entry) => entry.item.id)).toContain(b.id);

    await governor.feedback([a.id], { success: true });
    expect((await store.getItem(a.id, 'p1'))?.retrievalScore).toBeCloseTo(0.6, 6);
    expect((await store.getItem(b.id, 'p2'))?.retrievalScore).toBeCloseTo(0.5, 6);
  });

  it('promote -> retrieve -> feedback -> maintain', async () => {
    const store = new InMemoryKnowledgeStore();
    const governor = new MemoryGovernor({ store });

    const observed = await governor.observe(observation({ confidence: 0.6 }));
    await governor.promote(observed, 'project_knowledge', signals());

    const context = await governor.retrieve({ task: 'design payment retries', role: 'coding', projectId: 'p1' });
    expect(context.items.length).toBeGreaterThan(0);
    expect(store.retrievalLog.length).toBeGreaterThan(0);

    const updates = await governor.feedback([observed.id], { success: true });
    expect(updates.find((update) => update.itemId === observed.id)?.delta).toBeGreaterThan(0);

    const report = await governor.maintain();
    expect(report.items.length).toBeGreaterThan(0);
  });

  it('does not rewrite a row it did not change', async () => {
    const store = new InMemoryKnowledgeStore();
    const governor = new MemoryGovernor({ store, now: () => Date.parse('2026-01-02T00:00:00.000Z') });
    const observed = await governor.observe(observation({ confidence: 0.6 }));
    await governor.promote(observed, 'project_knowledge', signals());
    const save = vi.spyOn(store, 'saveItem');

    await governor.maintain();

    // Rewriting unchanged rows would overwrite a concurrent feedback update with the snapshot this
    // sweep read before it. The interleaved-retrieval regression is in
    // `knowledge-scope.integration.test.ts`; this pins the mechanism that prevents the lost update.
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps feedback that landed while the sweep was reading the same row', async () => {
    const now = Date.parse('2026-06-01T00:00:00.000Z');
    let itemId = '';
    // The sweep reads the corpus, then a concurrent feedback write lands before the sweep writes its
    // changed row back. The interleave is at the read, so it is deterministic and independent of the
    // write path being tested.
    class InterleavedStore extends InMemoryKnowledgeStore {
      private injected = false;

      override async allItems(): Promise<KnowledgeItem[]> {
        const snapshot = await super.allItems();
        if (!this.injected) {
          this.injected = true;
          const row = snapshot.find((entry) => entry.id === itemId);
          if (row === undefined) {
            throw new Error('the observation was not persisted');
          }
          // Exactly what `feedback()` writes: a raised retrieval score and a narrowed scope.
          await this.saveItem({ ...row, retrievalScore: 0.6, scope: 'reusable' });
        }
        return snapshot;
      }
    }

    const store = new InterleavedStore();
    const governor = new MemoryGovernor({ store, now: () => now });
    const observed = await governor.observe(observation({ scope: 'task', at: '2026-01-01T00:00:00.000Z' }));
    itemId = observed.id;

    const report = await governor.maintain();
    expect(report.markedStale).toBe(1);

    // Before the fix the sweep re-saved its whole snapshot here, writing the 0 and the `task` scope it
    // read back over the feedback — a lost update (FA-045).
    const after = await store.getItem(observed.id, 'p1');
    expect(after?.stale).toBe(true);
    expect(after?.retrievalScore).toBeCloseTo(0.6, 6);
    expect(after?.scope).toBe('reusable');
  });

  it('prunes retrieval telemetry older than the window (C2)', async () => {
    const store = new InMemoryKnowledgeStore();
    const now = Date.parse('2026-06-01T00:00:00.000Z');
    const governor = new MemoryGovernor({ store, now: () => now, retentionDays: 30 });

    store.retrievalLog.push(
      { id: 'old', taskHash: 'h', itemId: 'i', role: 'coding', tier: 1, outcome: 'retrieved', at: '2026-01-01T00:00:00.000Z' },
      { id: 'new', taskHash: 'h', itemId: 'i', role: 'coding', tier: 1, outcome: 'retrieved', at: '2026-05-31T00:00:00.000Z' },
    );

    const report = await governor.maintain();

    expect(report.pruned).toBe(1);
    expect(store.retrievalLog.map((entry) => entry.id)).toEqual(['new']);
  });

  it('does not decay a previous retrieval on a later feedback call (B5)', async () => {
    const store = new InMemoryKnowledgeStore();
    const governor = new MemoryGovernor({ store });
    const observed = await governor.observe(observation({ confidence: 0.6 }));
    const promoted = await governor.promote(observed, 'project_knowledge', signals());
    // Give the item headroom above the clamp floor, so a *second* decay would be observable. With a
    // score of 0 the old assertion (`>= 0`) passed whether or not it decayed again — it was vacuous.
    await store.saveItem({ ...promoted, retrievalScore: 0.5 });

    const context = await governor.retrieve({ task: 'design payment retries', role: 'coding', projectId: 'p1' });
    const ids = [...context.items, ...context.negativeKnowledge].map((entry) => entry.item.id);
    const [first] = await governor.feedback([], { success: false }, ids); // explicit retrieval context
    expect(first?.delta).toBe(-0.02);

    const updates = await governor.feedback([], { success: false }); // must be a no-op
    expect(updates).toEqual([]);
    // Exactly one decay: 0.5 - 0.02. Had the second call decayed too it would be 0.46.
    expect((await store.getItem(observed.id, 'p1'))?.retrievalScore).toBeCloseTo(0.48, 6);
  });

  it('logs one entry per served item in a single batch (H3)', async () => {
    const store = new InMemoryKnowledgeStore();
    const governor = new MemoryGovernor({ store });
    const observed = await governor.observe(observation({ confidence: 0.6 }));
    await governor.promote(observed, 'project_knowledge', signals());

    const context = await governor.retrieve({ task: 'design payment retries', role: 'coding', projectId: 'p1' });
    const served = context.items.length + context.negativeKnowledge.length;
    expect(store.retrievalLog).toHaveLength(served);
    expect(new Set(store.retrievalLog.map((entry) => entry.taskHash)).size).toBe(1);
  });

  it('records a contradiction without overwriting either side', async () => {
    const store = new InMemoryKnowledgeStore();
    const governor = new MemoryGovernor({ store });
    const a = await governor.observe(observation({ statement: 'cache everything', topic: 'perf' }));
    const b = await governor.observe(observation({ statement: 'cache nothing', topic: 'perf' }));

    const contradiction = await governor.contradict(a, b, {
      conditions: { a: 'read-heavy workload', b: 'write-heavy workload' },
      rationale: 'workload-dependent',
      at: '2026-02-01T00:00:00.000Z',
    });

    expect(contradiction.resolution).toBe('competing-conditions');
    expect(await store.listContradictions()).toHaveLength(1);
    const storedA = (await store.getItem(a.id, 'p1')) as KnowledgeItem;
    expect(storedA.statement).toBe('cache everything');
  });
});
