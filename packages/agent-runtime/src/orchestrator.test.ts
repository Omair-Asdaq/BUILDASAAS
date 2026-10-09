import { describe, expect, it } from 'vitest';
import { InMemoryKnowledgeStore, MemoryGovernor } from '@buildasaas/memory';
import { AgentMesh, DEFAULT_ROSTER, Orchestrator } from './index.js';
import type { AgentCard, AgentWorker, Verifier } from './index.js';

function worker(card: AgentCard): AgentWorker {
  return { card, handle: (skillId) => Promise.resolve({ skillId, done: true }) };
}

function pointVerifier(target: number): Verifier {
  return {
    distribution: (_id, _criterion, granularity) => {
      const distribution = new Array<number>(granularity).fill(0);
      const index = Math.min(granularity - 1, Math.max(0, Math.round(target * granularity) - 1));
      distribution[index] = 1;
      return Promise.resolve(distribution);
    },
  };
}

function mesh(withAdversaries = true): AgentMesh {
  const orchestrator = DEFAULT_ROSTER.find((card) => card.role === 'orchestrator');
  if (orchestrator === undefined) {
    throw new Error('no orchestrator in roster');
  }
  const built = new AgentMesh(orchestrator.id, undefined, {
    resolveProvenance: () => Promise.resolve(null),
  });
  for (const card of DEFAULT_ROSTER) {
    if (!withAdversaries && (card.role === 'critic' || card.role === 'red-team')) {
      continue;
    }
    built.register(worker(card));
  }
  return built;
}

const stage = { id: 'build-api', capability: 'implement-api', skillId: 'build-api', payload: { contract: 'x' } };

describe('single orchestrator', () => {
  it('routes a stage to a specialist and commissions an independent review', async () => {
    const orchestrator = new Orchestrator(mesh(), pointVerifier(0.9));
    const outcome = await orchestrator.runStage(stage);

    expect(outcome.producerId).toBe('agent:backend');
    expect(outcome.reviewerId).toBe('agent:critic');
    expect(outcome.reviewerId).not.toBe(outcome.producerId);
    expect(outcome.accepted).toBe(true);
    expect(outcome.score).toBeCloseTo(0.9, 5);
    expect(orchestrator.gate([outcome])).toEqual({ advanced: true, reason: 'all stages accepted' });
  });

  it('does not advance a stage that fails review', async () => {
    const orchestrator = new Orchestrator(mesh(), pointVerifier(0.3));
    const outcome = await orchestrator.runStage(stage);
    expect(outcome.accepted).toBe(false);
    const gate = orchestrator.gate([outcome]);
    expect(gate.advanced).toBe(false);
    expect(gate.reason).toMatch(/failed review/);
  });

  it('cannot review when no independent reviewer exists', async () => {
    const orchestrator = new Orchestrator(mesh(false), pointVerifier(0.9));
    await expect(orchestrator.runStage(stage)).rejects.toThrow(/no independent reviewer/);
  });

  it('reconciles conflicting outputs deterministically', () => {
    const orchestrator = new Orchestrator(mesh(), pointVerifier(0.9));
    const decision = orchestrator.reconcile([
      { id: 'candidate-a', score: 0.4 },
      { id: 'candidate-b', score: 0.8 },
      { id: 'candidate-c', score: 0.8 },
    ]);
    expect(decision.decision).toBe('candidate-b');
    expect(decision.rationale).toMatch(/highest verifier score/);
  });

  it('halts a stalled stage from the progress signal', () => {
    const orchestrator = new Orchestrator(mesh(), pointVerifier(0.9));
    expect(orchestrator.progressHalted([0.2, 0.3, 0.4])).toBe(false);
    expect(orchestrator.progressHalted([0.5, 0.4, 0.4])).toBe(true);
  });

  it('plans a goal into ordered stages', () => {
    const orchestrator = new Orchestrator(mesh(), pointVerifier(0.9));
    expect(orchestrator.plan('spec -> build -> verify')).toEqual(['spec', 'build', 'verify']);
  });

  it('enforces the run token budget', async () => {
    const orchestrator = new Orchestrator(mesh(), pointVerifier(0.9), { maxTokens: 1 });
    await expect(orchestrator.runStage({ ...stage, payload: { blob: 'x'.repeat(400) } })).rejects.toThrow(
      /budget exceeded/,
    );
  });
});

describe('orchestrator memory wiring (G1)', () => {
  const signals = {
    independentObservations: 1,
    projects: ['p1'],
    reproducible: true,
    authoritativeSupport: false,
    contradictedByAuthority: false,
  };

  it('retrieves before the stage and records the outcome as evidence', async () => {
    const store = new InMemoryKnowledgeStore();
    const memory = new MemoryGovernor({ store, now: () => Date.parse('2026-06-01T00:00:00.000Z') });

    const seeded = await memory.observe({
      kind: 'decision',
      statement: 'all money endpoints must be idempotent',
      topic: 'payments',
      scope: 'project',
      projectId: 'p1',
      confidence: 0.9,
      tags: ['constraint'],
      provenance: {
        source: 'agent:architect',
        date: '2026-05-01T00:00:00.000Z',
        verificationStatus: 'reproduced',
      },
      at: '2026-05-01T00:00:00.000Z',
    });
    await memory.promote(seeded, 'project_knowledge', signals);

    const orchestrator = new Orchestrator(mesh(), pointVerifier(0.9), { memory, projectId: 'p1' });
    const outcome = await orchestrator.runStage(stage);
    expect(outcome.accepted).toBe(true);

    // Rule 1 — the stage outcome is stored as evidence, not as established knowledge.
    const items = await store.allItems();
    expect(items.some((item) => item.statement.includes("stage 'build-api' was accepted"))).toBe(true);
  });

  it('an accepted stage raises the retrieval score of what it was given (F1)', async () => {
    const store = new InMemoryKnowledgeStore();
    const memory = new MemoryGovernor({ store, now: () => Date.parse('2026-06-01T00:00:00.000Z') });

    const seeded = await memory.observe({
      kind: 'decision',
      statement: 'all money endpoints must be idempotent',
      topic: 'payments',
      scope: 'project',
      projectId: 'p1',
      confidence: 0.9,
      tags: ['constraint'],
      provenance: {
        source: 'agent:architect',
        date: '2026-05-01T00:00:00.000Z',
        verificationStatus: 'reproduced',
      },
      at: '2026-05-01T00:00:00.000Z',
    });
    await memory.promote(seeded, 'project_knowledge', signals);

    const before = (await store.getItem(seeded.id))?.retrievalScore ?? -1;

    const orchestrator = new Orchestrator(mesh(), pointVerifier(0.9), { memory, projectId: 'p1' });
    const outcome = await orchestrator.runStage(stage);
    expect(outcome.accepted).toBe(true);

    const after = (await store.getItem(seeded.id))?.retrievalScore ?? -1;
    // The stage was accepted, so the knowledge it was given must be reinforced, not decayed.
    expect(after).toBeGreaterThan(before);
  });

  it('is advisory: memory failures never fail a stage', async () => {
    const failing = {
      retrieve: () => Promise.reject(new Error('memory down')),
      observe: () => Promise.reject(new Error('memory down')),
      feedback: () => Promise.reject(new Error('memory down')),
    } as unknown as MemoryGovernor;

    const orchestrator = new Orchestrator(mesh(), pointVerifier(0.9), { memory: failing });
    const outcome = await orchestrator.runStage(stage);
    expect(outcome.accepted).toBe(true);
  });

  it('behaves identically when no memory is configured', async () => {
    const orchestrator = new Orchestrator(mesh(), pointVerifier(0.9));
    const outcome = await orchestrator.runStage(stage);
    expect(outcome.accepted).toBe(true);
    expect(outcome.producerId).toBe('agent:backend');
  });
});
