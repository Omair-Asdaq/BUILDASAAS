import { describe, expect, it } from 'vitest';
import { AgentMesh, DEFAULT_ROSTER, cardsByRole } from './index.js';

const ADVERSARIAL_ROLES = ['orchestrator', 'critic', 'red-team'];

describe('roster cards', () => {
  it('has exactly one orchestrator that overlooks the mesh', () => {
    expect(cardsByRole('orchestrator')).toHaveLength(1);
  });

  it('gives every card at least one typed skill', () => {
    for (const card of DEFAULT_ROSTER) {
      expect(card.skills.length).toBeGreaterThan(0);
      for (const skill of card.skills) {
        expect(skill.inputSchema.length).toBeGreaterThan(0);
        expect(skill.outputSchema.length).toBeGreaterThan(0);
      }
    }
  });

  it('keeps backend and frontend tool sets disjoint', () => {
    const backend = cardsByRole('backend')[0];
    const frontend = cardsByRole('frontend')[0];
    expect(backend).toBeDefined();
    expect(frontend).toBeDefined();
    const overlap = (backend?.tools ?? []).filter((tool) => (frontend?.tools ?? []).includes(tool));
    expect(overlap).toEqual([]);
  });

  it('provides an independent reviewer for every producer role', () => {
    const orchestrator = DEFAULT_ROSTER.find((card) => card.role === 'orchestrator');
    if (orchestrator === undefined) {
      throw new Error('no orchestrator in roster');
    }
    const mesh = new AgentMesh(orchestrator.id, undefined, {
      resolveProvenance: () => Promise.resolve(null),
      // The subject here is the roster's review graph, not a policy decision.
      authorize: () => ({ result: 'allow', reason: 'allowed by the test authorizer' }),
    });
    for (const card of DEFAULT_ROSTER) {
      mesh.register({ card, handle: () => Promise.resolve(null) });
    }

    const producers = DEFAULT_ROSTER.filter((card) => !ADVERSARIAL_ROLES.includes(card.role));
    for (const producer of producers) {
      const reviewers = mesh.reviewersFor(producer.id);
      expect(reviewers.length, `role ${producer.role} has no reviewer`).toBeGreaterThan(0);
      for (const reviewer of reviewers) {
        expect(reviewer.modelFamily).not.toBe(producer.modelFamily);
      }
    }
  });

  it('signs the orchestrator and adversarial cards', () => {
    expect(cardsByRole('orchestrator')[0]?.signed).toBe(true);
    expect(cardsByRole('critic')[0]?.signed).toBe(true);
    expect(cardsByRole('red-team')[0]?.signed).toBe(true);
  });
});
