import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ROSTER,
  Orchestrator,
  fixedVerifier,
  meshFromRoster,
  verifyCandidate,
} from './index.js';
import type { AgentMeshOptions, MeshAuthorizer } from './mesh.js';

/** The policy decision these tests inject: the subject is wiring, not authorization. */
const ALLOW: MeshAuthorizer = () => ({ result: 'allow', reason: 'allowed by the test authorizer' });

/** A deployment with no provenance store at all: every `trusted` claim reads as untrusted. */
const NO_PROVENANCE: AgentMeshOptions = {
  resolveProvenance: () => Promise.resolve(null),
  authorize: ALLOW,
};

describe('fixed verifier', () => {
  it('scores the requested value', async () => {
    expect(await verifyCandidate(fixedVerifier(0.9), 'c1', 'artifact', { criteria: ['a'], repeats: 1, granularity: 10 })).toBeCloseTo(0.9, 6);
    expect(await verifyCandidate(fixedVerifier(0.3), 'c1', 'artifact', { criteria: ['a', 'b'], repeats: 2, granularity: 10 })).toBeCloseTo(0.3, 6);
  });

  it('expresses a zero score as the all-zero distribution', async () => {
    // A score of 0 is unrepresentable on the (0,1] scale, so it must come back as exactly 0 — not as
    // the lowest non-zero token.
    expect(await verifyCandidate(fixedVerifier(0), 'c1', 'artifact', { criteria: ['a'], repeats: 1, granularity: 10 })).toBe(0);
  });
});

describe('mesh from roster', () => {
  it('registers the whole roster behind one executor and dispatches through it', async () => {
    const mesh = meshFromRoster((card, skillId) => Promise.resolve({ by: card.id, skillId }), NO_PROVENANCE);
    expect(mesh.cards()).toHaveLength(DEFAULT_ROSTER.length);
    const handoff = await mesh.dispatch({
      from: 'agent:orchestrator',
      capability: 'implement-api',
      skillId: 'build-api',
      payload: {},
    });
    expect(handoff.task.to).toBe('agent:backend');
    expect(handoff.result).toEqual({ by: 'agent:backend', skillId: 'build-api' });
  });
});

describe('orchestrator-reviewer task tree', () => {
  it('dispatches a review task to the reviewer and uses its score', async () => {
    const mesh = meshFromRoster((card, skillId) => {
      if (skillId === 'review-artifact') {
        return Promise.resolve({ score: 0.75 });
      }
      return Promise.resolve({ by: card.id, skillId });
    }, NO_PROVENANCE);
    const orchestrator = new Orchestrator(mesh, fixedVerifier(0.1));

    const outcome = await orchestrator.runStage({
      id: 'stage-1',
      capability: 'implement-api',
      skillId: 'build-api',
      payload: {},
    });

    expect(outcome.producerId).toBe('agent:backend');
    expect(outcome.reviewerId).toBe('agent:critic');
    expect(outcome.score).toBeCloseTo(0.75, 6);
    expect(outcome.accepted).toBe(true);
    // one producer task + one reviewer task, both under the same context.
    expect(mesh.tasks()).toHaveLength(2);
    expect(mesh.tasks()[0]?.contextId).not.toBeUndefined();
  });
});
