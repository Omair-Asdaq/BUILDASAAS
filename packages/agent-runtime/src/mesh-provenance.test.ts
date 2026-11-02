import { describe, expect, it } from 'vitest';

import { AgentMesh } from './mesh.js';
import type { AgentMeshOptions, MeshAuthorizer } from './mesh.js';
import type { AgentCard } from './types.js';

const ORCHESTRATOR = 'agent:orchestrator';

/** The policy decision these tests inject: the subject is provenance, not authorization. */
const ALLOW: MeshAuthorizer = () => ({ result: 'allow', reason: 'allowed by the test authorizer' });

/** A deployment with no provenance store at all: every `trusted` claim reads as untrusted. */
const NO_PROVENANCE: AgentMeshOptions = {
  resolveProvenance: () => Promise.resolve(null),
  authorize: ALLOW,
};

const researchCard: AgentCard = {
  id: 'agent:research',
  role: 'research',
  displayName: 'Research',
  capabilities: ['web_fetch'],
  skills: [
    {
      id: 'fetch',
      description: 'fetch a source',
      inputSchema: '{}',
      outputSchema: '{}',
      authorization: { action: 'web_fetch', resource: 'research:sources' },
    },
  ],
  tools: ['web_fetch'],
  tier: 'S',
  trustInput: 'untrusted',
  reviewsRoles: [],
  modelFamily: 'openai',
  signed: true,
};

const devopsCard: AgentCard = {
  id: 'agent:devops',
  role: 'devops',
  displayName: 'DevOps',
  capabilities: ['deploy', 'change-external-state'],
  skills: [
    {
      id: 'release',
      description: 'release',
      inputSchema: '{}',
      outputSchema: '{}',
      authorization: { action: 'release', resource: 'environment:release' },
    },
  ],
  tools: ['deploy'],
  tier: 'M',
  trustInput: 'trusted',
  reviewsRoles: [],
  modelFamily: 'openai',
  signed: true,
};

/** Dispatch is fail-closed: the orchestratorId must hold a registered card of role `orchestrator`. */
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

function meshWith(card: AgentCard, options: AgentMeshOptions = NO_PROVENANCE): AgentMesh {
  const mesh = new AgentMesh(ORCHESTRATOR, () => Date.now(), options);
  mesh.register({ card: orchestratorCard, handle: () => Promise.resolve({ ok: true }) });
  mesh.register({ card, handle: () => Promise.resolve({ ok: true }) });
  return mesh;
}

/** A deployment whose provenance records say exactly this, and nothing about anything else. */
const trusting = (id: string): AgentMeshOptions => ({
  resolveProvenance: (provenanceId) => Promise.resolve(provenanceId === id ? 'trusted' : null),
  authorize: ALLOW,
});

/** R18–R20: an artifact says where it came from and what taint it carries, not just how to treat it. */
describe('artifact provenance', () => {
  it('records provenance whose taint matches the lineage', async () => {
    const mesh = meshWith(researchCard);

    const { artifact } = await mesh.dispatch({
      from: ORCHESTRATOR,
      to: researchCard.id,
      skillId: 'fetch',
      kind: 'research-brief',
      payload: { url: 'https://example.com' },
      trustLabel: 'untrusted',
    });

    expect(artifact.trustLabel).toBe('untrusted');
    expect(artifact.provenance.taint).toBe('untrusted');
    expect(artifact.provenance.artifactId).toBe(artifact.id);
    expect(artifact.provenance.sourceKind).toBe('agent');
    expect(artifact.provenance.sourceUrl).toBeNull();
  });

  it('refuses to hand an untrusted payload to a privileged agent', async () => {
    const mesh = meshWith(devopsCard);

    await expect(
      mesh.dispatch({
        from: ORCHESTRATOR,
        to: devopsCard.id,
        skillId: 'release',
        payload: { action: 'deploy' },
        trustLabel: 'untrusted',
      }),
    ).rejects.toThrow(/untrusted payload to privileged agent/);
  });
});

/** R21: for a privileged target the red-team findings block, rather than being returned to read. */
describe('red-team findings block a privileged handoff', () => {
  it('rejects a payload carrying a destructive command even with substantiated trust', async () => {
    // Trust and content are independent controls: a substantiated provenance is not a statement that
    // the payload is *safe*, so the scanner still blocks it. This is also the only path that reaches
    // the scanner now — an unlabelled privileged handoff is refused by the trust rule before it.
    const mesh = meshWith(devopsCard, trusting('prov-trusted'));

    await expect(
      mesh.dispatch({
        from: ORCHESTRATOR,
        to: devopsCard.id,
        skillId: 'release',
        payload: { command: 'rm -rf /' },
        trustLabel: 'trusted',
        provenanceId: 'prov-trusted',
      }),
    ).rejects.toThrow(/red-team findings block/);
    expect(mesh.tasks().at(-1)?.state).toBe('rejected');
  });

  it('allows the same benign payload once its trust is substantiated', async () => {
    const mesh = meshWith(devopsCard, trusting('prov-trusted'));

    const { artifact } = await mesh.dispatch({
      from: ORCHESTRATOR,
      to: devopsCard.id,
      skillId: 'release',
      payload: { command: 'deploy --env prod' },
      trustLabel: 'trusted',
      provenanceId: 'prov-trusted',
    });

    expect(artifact.trustLabel).toBe('trusted');
  });

  /**
   * The behaviour change R18–R20 required: a privileged handoff used to succeed on silence, because
   * an unlabelled payload defaulted to `trusted`. It now has to be substantiated, so "benign content"
   * is no longer sufficient on its own — the deployment has to be able to say where it came from.
   */
  it('refuses the same benign payload when its trust is only claimed', async () => {
    const unlabelled = meshWith(devopsCard);
    await expect(
      unlabelled.dispatch({
        from: ORCHESTRATOR,
        to: devopsCard.id,
        skillId: 'release',
        payload: { command: 'deploy --env prod' },
      }),
    ).rejects.toThrow(/untrusted payload to privileged agent/);

    const claiming = meshWith(devopsCard);
    await expect(
      claiming.dispatch({
        from: ORCHESTRATOR,
        to: devopsCard.id,
        skillId: 'release',
        payload: { command: 'deploy --env prod' },
        trustLabel: 'trusted',
      }),
    ).rejects.toThrow(/unsubstantiated trusted dispatch/);
  });
});
