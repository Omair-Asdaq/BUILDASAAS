import { describe, expect, it, vi } from 'vitest';

import { AgentMesh, DEFAULT_ROSTER } from './index.js';
import type { AgentMeshOptions } from './mesh.js';
import type { AgentCard } from './types.js';

const ORCHESTRATOR = 'agent:orchestrator';
const PROVENANCE = 'prov-trusted-1';

const NO_PROVENANCE: AgentMeshOptions = { resolveProvenance: () => Promise.resolve(null) };
const provenanceBacked = (taints: Record<string, 'trusted' | 'untrusted'>): AgentMeshOptions => ({
  resolveProvenance: (id) => Promise.resolve(taints[id] ?? null),
});

const orchestratorCard: AgentCard = {
  id: ORCHESTRATOR,
  role: 'orchestrator',
  displayName: 'Orchestrator',
  capabilities: [],
  skills: [],
  tools: [],
  tier: 'L',
  trustInput: 'trusted',
  reviewsRoles: [],
  modelFamily: 'family-orchestrator',
  signed: true,
};

/** Declares exactly `release`. Asked to do anything else, it must not be called. */
const devopsCard: AgentCard = {
  id: 'agent:devops',
  role: 'devops',
  displayName: 'DevOps',
  capabilities: ['deploy'],
  skills: [{ id: 'release', description: 'release', inputSchema: '{}', outputSchema: '{}' }],
  tools: ['deploy'],
  tier: 'M',
  trustInput: 'trusted',
  reviewsRoles: [],
  modelFamily: 'openai',
  signed: true,
};

function spyMesh(card: AgentCard, options: AgentMeshOptions = NO_PROVENANCE) {
  const handle = vi.fn(() => Promise.resolve({ ok: true }));
  const mesh = new AgentMesh(ORCHESTRATOR, () => Date.now(), options);
  mesh.register({ card: orchestratorCard, handle: () => Promise.resolve({ ok: true }) });
  mesh.register({ card, handle });
  return { mesh, handle };
}

describe('R23 — an agent invokes only the tools its own card declares', () => {
  it('refuses a skill the target never declared, and never calls its handler', async () => {
    const { mesh, handle } = spyMesh(devopsCard);

    await expect(
      mesh.dispatch({
        from: ORCHESTRATOR,
        to: devopsCard.id,
        skillId: 'wipe-database',
        payload: { everything: true },
      }),
    ).rejects.toThrow(/does not declare skill 'wipe-database'/);

    // The refusal is the control: a handler that ran even as a no-op would be the gap this closes.
    expect(handle).not.toHaveBeenCalled();
    expect(mesh.tasks().at(-1)?.state).toBe('rejected');
  });

  it('refuses an undeclared skill even under substantiated trust, because trust is not authority', async () => {
    // The strongest label this deployment can produce still cannot widen a card. Otherwise an input
    // that proved its trust could reach a capability no card granted it.
    const { mesh, handle } = spyMesh(devopsCard, provenanceBacked({ [PROVENANCE]: 'trusted' }));

    await expect(
      mesh.dispatch({
        from: ORCHESTRATOR,
        to: devopsCard.id,
        skillId: 'release-everything',
        payload: {},
        trustLabel: 'trusted',
        provenanceId: PROVENANCE,
      }),
    ).rejects.toThrow(/does not declare skill/);
    expect(handle).not.toHaveBeenCalled();
  });

  it('still dispatches a declared skill, so the guard is a boundary and not a block', async () => {
    const { mesh, handle } = spyMesh(devopsCard, provenanceBacked({ [PROVENANCE]: 'trusted' }));

    const { result, artifact } = await mesh.dispatch({
      from: ORCHESTRATOR,
      to: devopsCard.id,
      skillId: 'release',
      payload: {},
      trustLabel: 'trusted',
      provenanceId: PROVENANCE,
    });

    expect(handle).toHaveBeenCalledOnce();
    expect(result).toEqual({ ok: true });
    expect(artifact.kind).toBe('release');
  });
});

describe('a reviewing card must declare the skill a review is commissioned with', () => {
  it('refuses to register a critic that cannot receive the review dispatch', () => {
    const { mesh } = spyMesh(devopsCard);
    const muteCritic: AgentCard = {
      id: 'agent:mute-critic',
      role: 'critic',
      displayName: 'Mute Critic',
      capabilities: ['review'],
      // The exact defect: a reviewer that advertises `review` but cannot be handed `review-artifact`.
      skills: [{ id: 'read-file', description: 'read', inputSchema: '{}', outputSchema: '{}' }],
      tools: [],
      tier: 'L',
      trustInput: 'trusted',
      reviewsRoles: [],
      modelFamily: 'family-x',
      signed: true,
    };
    expect(() => mesh.register({ card: muteCritic, handle: () => Promise.resolve({}) })).toThrow(
      /does not declare skill 'review-artifact'/,
    );
  });

  it('the shipped roster is internally consistent: every reviewer declares review-artifact', () => {
    const mesh = new AgentMesh(ORCHESTRATOR, () => Date.now(), NO_PROVENANCE);
    for (const card of DEFAULT_ROSTER) {
      mesh.register({ card, handle: () => Promise.resolve({ ok: true }) });
    }
    const reviewerRoles = (role: AgentCard['role']): boolean =>
      role === 'critic' || role === 'red-team';
    for (const card of mesh.cards().filter((c) => reviewerRoles(c.role) || c.reviewsRoles.length > 0)) {
      expect(card.skills.map((skill) => skill.id)).toContain('review-artifact');
    }
  });
});

describe('R22 — the Rule of Two is unrepresentable, not merely checked at dispatch', () => {
  const capable = (trustInput: 'trusted' | 'untrusted', capabilities: string[]): AgentCard => ({
    id: 'agent:ambitious',
    role: 'analyst',
    displayName: 'Ambitious',
    capabilities,
    skills: [],
    tools: [],
    tier: 'M',
    trustInput,
    reviewsRoles: [],
    modelFamily: 'family-y',
    signed: true,
  });

  it('refuses to register a card that takes untrusted input and holds a privileged capability', () => {
    const { mesh } = spyMesh(devopsCard);
    // The exact card the risk names: untrusted input plus `deploy`. Before this, the combination was
    // constructible and only refused per-dispatch, so the card's existence was the gap.
    expect(() =>
      mesh.register({ card: capable('untrusted', ['deploy']), handle: () => Promise.resolve({}) }),
    ).toThrow(/Rule of Two/);
  });

  it('names every privileged capability it refuses, not just the first', () => {
    const { mesh } = spyMesh(devopsCard);
    expect(() =>
      mesh.register({
        card: capable('untrusted', ['read', 'deploy', 'change-external-state']),
        handle: () => Promise.resolve({}),
      }),
    ).toThrow(/deploy, change-external-state/);
  });

  it('still registers the two permitted combinations, so the rule is a boundary and not a block', () => {
    // Untrusted input but no privileged capability (reasoning, not authority)…
    const untrustedOnly = spyMesh(devopsCard);
    expect(() =>
      untrustedOnly.mesh.register({
        card: capable('untrusted', ['read', 'score']),
        handle: () => Promise.resolve({}),
      }),
    ).not.toThrow();
    // …and privileged capability but trusted input.
    const privilegedOnly = spyMesh(devopsCard);
    expect(() =>
      privilegedOnly.mesh.register({
        card: capable('trusted', ['deploy']),
        handle: () => Promise.resolve({}),
      }),
    ).not.toThrow();
  });

  it('the shipped roster obeys it — research is the only untrusted-input card and holds no privilege', () => {
    const mesh = new AgentMesh(ORCHESTRATOR, () => Date.now(), NO_PROVENANCE);
    for (const card of DEFAULT_ROSTER) {
      mesh.register({ card, handle: () => Promise.resolve({ ok: true }) });
    }
    for (const card of mesh.cards().filter((c) => c.trustInput === 'untrusted')) {
      expect(card.capabilities).not.toContain('deploy');
    }
  });
});
