import { describe, expect, it } from 'vitest';
import { InMemoryKnowledgeStore, MemoryGovernor } from '@buildasaas/memory';
import { AgentMesh, DEFAULT_ROSTER, Orchestrator } from './index.js';
import type { AgentCard, AgentWorker, Verifier } from './index.js';

/** The policy decision these tests inject: the subject is routing and review, not authorization. */
const ALLOW = () => ({ result: 'allow' as const, reason: 'allowed by the test authorizer' });

/**
 * A worker body. A reviewer (`review-artifact`) returns a score when one is supplied — so a test
 * exercises a real *dispatched* review rather than silently falling back to the orchestrator's own
 * verifier (which would not be independent).
 */
function worker(card: AgentCard, reviewScore?: number): AgentWorker {
  return {
    card,
    handle: (skillId) =>
      skillId === 'review-artifact' && reviewScore !== undefined
        ? Promise.resolve({ score: reviewScore })
        : Promise.resolve({ skillId, done: true }),
  };
}

function pointVerifier(target: number): Verifier {
  return {
    distribution: (_id, _content, _criterion, granularity) => {
      const distribution = new Array<number>(granularity).fill(0);
      const index = Math.min(granularity - 1, Math.max(0, Math.round(target * granularity) - 1));
      distribution[index] = 1;
      return Promise.resolve(distribution);
    },
  };
}

function mesh(withAdversaries = true, reviewScore?: number): AgentMesh {
  const orchestrator = DEFAULT_ROSTER.find((card) => card.role === 'orchestrator');
  if (orchestrator === undefined) {
    throw new Error('no orchestrator in roster');
  }
  const built = new AgentMesh(orchestrator.id, undefined, {
    resolveProvenance: () => Promise.resolve(null),
    authorize: ALLOW,
  });
  for (const card of DEFAULT_ROSTER) {
    if (!withAdversaries && (card.role === 'critic' || card.role === 'red-team')) {
      continue;
    }
    built.register(worker(card, reviewScore));
  }
  return built;
}

/** A full roster whose reviewer dispatch always fails. */
function failingReviewerMesh(): AgentMesh {
  const orchestrator = DEFAULT_ROSTER.find((card) => card.role === 'orchestrator');
  if (orchestrator === undefined) {
    throw new Error('no orchestrator in roster');
  }
  const built = new AgentMesh(orchestrator.id, undefined, {
    resolveProvenance: () => Promise.resolve(null),
    authorize: ALLOW,
  });
  for (const card of DEFAULT_ROSTER) {
    built.register({
      card,
      handle: (skillId) =>
        card.role === 'critic'
          ? Promise.reject(new Error('reviewer down'))
          : Promise.resolve({ skillId, done: true }),
    });
  }
  return built;
}

const stage = { id: 'build-api', capability: 'implement-api', skillId: 'build-api', payload: { contract: 'x' } };

describe('single orchestrator', () => {
  it('gives the reviewer the original task even if the producer mutates its input', async () => {
    const root = DEFAULT_ROSTER.find((card) => card.role === 'orchestrator');
    if (root === undefined) throw new Error('no orchestrator in roster');
    const built = new AgentMesh(root.id, undefined, { resolveProvenance: () => Promise.resolve(null), authorize: ALLOW });
    let reviewPayload: unknown;
    for (const card of DEFAULT_ROSTER) {
      built.register({ card, handle: (skillId, payload) => {
        if (skillId === 'review-artifact') {
          reviewPayload = payload;
          return Promise.resolve({ score: 0.9 });
        }
        (payload as { requirement: string }).requirement = 'producer changed this';
        return Promise.resolve({ implementation: 'fixture' });
      } });
    }
    await new Orchestrator(built, pointVerifier(0.1)).runStage({ ...stage, payload: { requirement: 'original requirement' } });
    expect(reviewPayload).toMatchObject({ task: { requirement: 'original requirement' } });
  });

  it('refuses review without an original task', async () => {
    const outcome = await new Orchestrator(mesh(true, 0.9), pointVerifier(0.1)).runStage({ ...stage, payload: undefined });
    expect(outcome.accepted).toBe(false);
    expect(outcome.reviewDetail).toContain('original task is unavailable');
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -0.1, 1.1])('refuses invalid reviewer score %s', async (score) => {
    const outcome = await new Orchestrator(mesh(true, score), pointVerifier(0.9)).runStage(stage);
    expect(outcome.accepted).toBe(false);
    expect(outcome.score).toBe(0);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, -0.1, 1.1])('rejects invalid acceptance threshold %s', (threshold) => {
    expect(() => new Orchestrator(mesh(true, 0.5), pointVerifier(0.9), {
      reviewerPolicy: { criteria: ['output'], repeats: 1, granularity: 10, acceptThreshold: threshold },
    })).toThrow(/threshold/);
  });

  it('does not let caller mutation lower the configured acceptance threshold', async () => {
    const policy = { criteria: ['output'], repeats: 1, granularity: 10, acceptThreshold: 0.8 };
    const orchestrator = new Orchestrator(mesh(true, 0.5), pointVerifier(0.9), { reviewerPolicy: policy });
    policy.acceptThreshold = 0;
    expect((await orchestrator.runStage(stage)).accepted).toBe(false);
  });

  it('delivers the produced artifact content to the independent reviewer', async () => {
    const root = DEFAULT_ROSTER.find((card) => card.role === 'orchestrator');
    if (root === undefined) throw new Error('no orchestrator in roster');
    const built = new AgentMesh(root.id, undefined, { resolveProvenance: () => Promise.resolve(null), authorize: ALLOW });
    let reviewPayload: unknown;
    for (const card of DEFAULT_ROSTER) {
      built.register({
        card,
        handle: (skillId, payload) => {
          if (skillId === 'review-artifact') {
            reviewPayload = structuredClone(payload);
            (payload as { content: { implementation: string } }).content.implementation = 'reviewer mutation';
            return Promise.resolve({ score: 0.9 });
          }
          return Promise.resolve({ implementation: 'fixture implementation' });
        },
      });
    }
    const outcome = await new Orchestrator(built, pointVerifier(0.1)).runStage(stage);
    expect(outcome.accepted).toBe(true);
    expect(reviewPayload).toMatchObject({ content: { implementation: 'fixture implementation' } });
    expect(outcome.artifact.content).toEqual({ implementation: 'fixture implementation' });
  });

  it('refuses uncloneable artifacts instead of reviewing partial content', async () => {
    const root = DEFAULT_ROSTER.find((card) => card.role === 'orchestrator');
    if (root === undefined) throw new Error('no orchestrator in roster');
    const built = new AgentMesh(root.id, undefined, { resolveProvenance: () => Promise.resolve(null), authorize: ALLOW });
    let reviews = 0;
    for (const card of DEFAULT_ROSTER) {
      built.register({ card, handle: (skillId) => {
        if (skillId === 'review-artifact') reviews += 1;
        return Promise.resolve({ work: () => 'uncopyable' });
      } });
    }
    const outcome = await new Orchestrator(built, pointVerifier(0.9)).runStage(stage);
    expect(outcome.accepted).toBe(false);
    expect(reviews).toBe(0);
    expect(outcome.reviewDetail).toContain('review unavailable');
  });

  it('does not call the fallback verifier after reviewer policy denial', async () => {
    const root = DEFAULT_ROSTER.find((card) => card.role === 'orchestrator');
    if (root === undefined) throw new Error('no orchestrator in roster');
    const built = new AgentMesh(root.id, undefined, {
      resolveProvenance: () => Promise.resolve(null),
      authorize: (request) => request.resource === 'artifact:review'
        ? { result: 'deny', reason: 'review denied' }
        : { result: 'allow', reason: 'fixture' },
    });
    for (const card of DEFAULT_ROSTER) built.register(worker(card, 0.9));
    let verifierCalls = 0;
    const verifier: Verifier = {
      distribution: () => { verifierCalls += 1; return Promise.resolve([1]); },
    };
    const outcome = await new Orchestrator(built, verifier).runStage(stage);
    expect(outcome.accepted).toBe(false);
    expect(verifierCalls).toBe(0);
  });

  it('does not call the verifier when a reviewer returns no score', async () => {
    let verifierCalls = 0;
    const verifier: Verifier = {
      distribution: () => { verifierCalls += 1; return Promise.resolve([1]); },
    };
    const outcome = await new Orchestrator(mesh(), verifier).runStage(stage);
    expect(outcome.accepted).toBe(false);
    expect(outcome.reviewDetail).toContain('reviewer returned no score');
    expect(verifierCalls).toBe(0);
  });

  it('routes a stage to a specialist and commissions an independent review', async () => {
    const orchestrator = new Orchestrator(mesh(true, 0.9), pointVerifier(0.9));
    const outcome = await orchestrator.runStage(stage);

    expect(outcome.producerId).toBe('agent:backend');
    expect(outcome.reviewerId).toBe('agent:critic');
    expect(outcome.reviewerId).not.toBe(outcome.producerId);
    expect(outcome.accepted).toBe(true);
    expect(outcome.score).toBeCloseTo(0.9, 5);
    expect(orchestrator.gate([outcome])).toEqual({ advanced: true, reason: 'all stages accepted' });
  });

  it('does not advance a stage that fails review', async () => {
    const orchestrator = new Orchestrator(mesh(true, 0.3), pointVerifier(0.3));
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

  it('refuses review without invoking the verifier when the reviewer dispatch fails', async () => {
    const orchestrator = new Orchestrator(failingReviewerMesh(), pointVerifier(0.99));
    const outcome = await orchestrator.runStage(stage);

    // A fallback would be an unauthorized external call and would not be an independent review.
    expect(outcome.independent).toBe(false);
    expect(outcome.accepted).toBe(false);
    expect(outcome.reviewDetail).toMatch(/review unavailable/);
    expect(outcome.reviewDetail).toMatch(/reviewer down/); // the failure reason is preserved
    expect(orchestrator.gate([outcome]).advanced).toBe(false);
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

    const orchestrator = new Orchestrator(mesh(true, 0.9), pointVerifier(0.9), { memory, projectId: 'p1' });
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

    const before = (await store.getItem(seeded.id, 'p1'))?.retrievalScore ?? -1;

    const orchestrator = new Orchestrator(mesh(true, 0.9), pointVerifier(0.9), { memory, projectId: 'p1' });
    const outcome = await orchestrator.runStage(stage);
    expect(outcome.accepted).toBe(true);

    const after = (await store.getItem(seeded.id, 'p1'))?.retrievalScore ?? -1;
    // The stage was accepted, so the knowledge it was given must be reinforced, not decayed.
    expect(after).toBeGreaterThan(before);
  });

  it('is advisory: memory failures never fail a stage', async () => {
    const failing = {
      retrieve: () => Promise.reject(new Error('memory down')),
      observe: () => Promise.reject(new Error('memory down')),
      feedback: () => Promise.reject(new Error('memory down')),
    } as unknown as MemoryGovernor;

    const orchestrator = new Orchestrator(mesh(true, 0.9), pointVerifier(0.9), { memory: failing });
    const outcome = await orchestrator.runStage(stage);
    expect(outcome.accepted).toBe(true);
  });

  it('behaves identically when no memory is configured', async () => {
    const orchestrator = new Orchestrator(mesh(true, 0.9), pointVerifier(0.9));
    const outcome = await orchestrator.runStage(stage);
    expect(outcome.accepted).toBe(true);
    expect(outcome.producerId).toBe('agent:backend');
  });
});

describe('family-checked review (Phase 3b)', () => {
  function card(overrides: Partial<AgentCard> & Pick<AgentCard, 'id' | 'role' | 'modelFamily'>): AgentCard {
    return {
      displayName: overrides.id,
      capabilities: [],
      skills: [],
      tools: [],
      tier: 'M',
      trustInput: 'trusted',
      reviewsRoles: [],
      signed: true,
      ...overrides,
    };
  }

  const orchestratorCard = card({ id: 'agent:orchestrator', role: 'orchestrator', modelFamily: 'family-o' });
  const coder = card({
    id: 'agent:backend',
    role: 'backend',
    modelFamily: 'family-a',
    capabilities: ['implement-api'],
    skills: [
      {
        id: 'build-api',
        description: 'build',
        inputSchema: '{}',
        outputSchema: '{}',
        authorization: { action: 'write', resource: 'workspace' },
      },
    ],
  });
  const criticBase: Pick<AgentCard, 'id' | 'role' | 'reviewsRoles' | 'skills'> = {
    id: 'agent:critic',
    role: 'critic',
    reviewsRoles: ['backend'],
    skills: [
      {
        id: 'review-artifact',
        description: 'review',
        inputSchema: '{}',
        outputSchema: '{}',
        authorization: { action: 'read', resource: 'artifact:review' },
      },
    ],
  };

  function familyMesh(criticFamily: string, reviewScore?: number): AgentMesh {
    const critic = card({ ...criticBase, modelFamily: criticFamily });
    const built = new AgentMesh(orchestratorCard.id, undefined, {
      resolveProvenance: () => Promise.resolve(null),
      authorize: ALLOW,
    });
    for (const entry of [orchestratorCard, coder, critic]) {
      built.register(worker(entry, reviewScore));
    }
    return built;
  }

  const buildStage = { id: 'build-api', capability: 'implement-api', skillId: 'build-api', payload: {} };

  it('accepts a review from a different family', async () => {
    const orchestrator = new Orchestrator(familyMesh('family-c', 0.9), pointVerifier(0.9));
    const outcome = await orchestrator.runStage(buildStage);
    expect(outcome.independent).toBe(true);
    expect(outcome.accepted).toBe(true);
  });

  it('refuses a same-family review, records it, and never passes it', async () => {
    const orchestrator = new Orchestrator(familyMesh('family-a'), pointVerifier(0.9));
    const outcome = await orchestrator.runStage(buildStage);

    expect(outcome.independent).toBe(false);
    expect(outcome.accepted).toBe(false);
    expect(outcome.reviewDetail).toMatch(/same-family, not independent/);
    // A perfect verifier score cannot rescue it: the review could not vouch for the work.
    expect(outcome.score).toBe(0);
    expect(orchestrator.gate([outcome]).advanced).toBe(false);
  });

  it('prefers an independent reviewer when one exists', () => {
    const mesh = familyMesh('family-a');
    const independentCritic = card({ ...criticBase, id: 'agent:critic-independent', modelFamily: 'family-d' });
    mesh.register(worker(independentCritic));

    expect(mesh.reviewCandidateFor('agent:backend')).toEqual({
      reviewer: independentCritic,
      independent: true,
    });
    // The allowed set still names the same-family reviewer, so the fallback is visible rather than lost.
    expect(mesh.allowedReviewersFor('agent:backend').map((entry) => entry.id).sort()).toEqual([
      'agent:critic',
      'agent:critic-independent',
    ]);
  });

  it('refuses to admit a card that declares no family', () => {
    const built = new AgentMesh(orchestratorCard.id, undefined, {
      resolveProvenance: () => Promise.resolve(null),
      authorize: ALLOW,
    });
    built.register(worker(orchestratorCard));
    expect(() => built.register(worker(card({ id: 'agent:ghost', role: 'backend', modelFamily: '  ' })))).toThrow(
      /no declared modelFamily/,
    );
  });
});
