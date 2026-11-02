import { describe, expect, it } from 'vitest';

import { AgentMesh, DEFAULT_ROSTER } from './index.js';
import type { AgentMeshOptions, MeshAuthorizer } from './mesh.js';
import type { AgentCard, AgentWorker } from './index.js';
import type { TrustLabel } from '@buildasaas/shared-types';

/** The policy decision these tests inject: the subject is trust, routing and abort, not authorization. */
const ALLOW: MeshAuthorizer = () => ({ result: 'allow', reason: 'allowed by the test authorizer' });

/** A deployment with no provenance store at all: every `trusted` claim reads as untrusted. */
const NO_PROVENANCE: AgentMeshOptions = {
  resolveProvenance: () => Promise.resolve(null),
  authorize: ALLOW,
};

function worker(card: AgentCard, result: unknown = { ok: true }): AgentWorker {
  return { card, handle: () => Promise.resolve(result) };
}

function buildMesh(options: AgentMeshOptions = NO_PROVENANCE): AgentMesh {
  const orchestrator = DEFAULT_ROSTER.find((card) => card.role === 'orchestrator');
  if (orchestrator === undefined) {
    throw new Error('roster has no orchestrator');
  }
  const mesh = new AgentMesh(orchestrator.id, () => Date.now(), options);
  for (const card of DEFAULT_ROSTER) {
    mesh.register(worker(card));
  }
  return mesh;
}

/** A deployment whose provenance records say exactly this, and nothing about anything else. */
function provenanceBacked(taints: Record<string, TrustLabel>): AgentMeshOptions {
  return { resolveProvenance: (id) => Promise.resolve(taints[id] ?? null), authorize: ALLOW };
}

const dispatch = { skillId: 'build-api', capability: 'implement-api', payload: { contract: 'x' } };

/**
 * R18–R20 at this boundary: a `trusted` claim is honoured only against a provenance the deployment
 * recorded. A claim naming a record it does not have is a fact about the input, so the payload is
 * carried as untrusted rather than refused outright — the same rule the executor applies.
 */
describe('mesh trust is resolved, never declared', () => {
  it('reads a trusted claim with no provenance row as untrusted', async () => {
    const mesh = buildMesh(provenanceBacked({ 'prov-known': 'trusted' }));

    const { artifact } = await mesh.dispatch({
      from: 'agent:orchestrator',
      ...dispatch,
      trustLabel: 'trusted',
      provenanceId: 'prov-unknown',
    });

    expect(artifact.trustLabel).toBe('untrusted');
    expect(artifact.provenance.taint).toBe('untrusted');
  });

  it('honours the same claim once the record exists', async () => {
    const mesh = buildMesh(provenanceBacked({ 'prov-known': 'trusted' }));

    const { artifact } = await mesh.dispatch({
      from: 'agent:orchestrator',
      ...dispatch,
      trustLabel: 'trusted',
      provenanceId: 'prov-known',
    });

    expect(artifact.trustLabel).toBe('trusted');
  });
});

describe('agent mesh', () => {
  it('has exactly one orchestrator and rejects a second', () => {
    const mesh = buildMesh();
    expect(mesh.orchestrators()).toHaveLength(1);
    const second: AgentCard = { ...(DEFAULT_ROSTER[1] as AgentCard), id: 'agent:other', role: 'orchestrator' };
    expect(() => mesh.register(worker(second))).toThrow(/exactly one orchestrator/);
  });

  it('discovers agents by capability', () => {
    const mesh = buildMesh();
    expect(mesh.discover('implement-api').map((card) => card.id)).toEqual(['agent:backend']);
    expect(mesh.discover('build-ui').map((card) => card.id)).toEqual(['agent:frontend']);
  });

  it('rejects dispatch from anyone other than the orchestrator', async () => {
    const mesh = buildMesh();
    await expect(
      mesh.dispatch({ from: 'agent:backend', skillId: 'build-api', capability: 'implement-api', payload: {} }),
    ).rejects.toThrow(/only the orchestrator/);
  });

  it('routes to separate backend and frontend agents', async () => {
    const mesh = buildMesh();
    const backend = await mesh.dispatch({ from: 'agent:orchestrator', ...dispatch });
    expect(backend.task.to).toBe('agent:backend');
    const frontend = await mesh.dispatch({
      from: 'agent:orchestrator',
      skillId: 'build-ui',
      capability: 'build-ui',
      payload: {},
    });
    expect(frontend.task.to).toBe('agent:frontend');
    expect(backend.task.state).toBe('completed');
    expect(frontend.task.state).toBe('completed');
  });

  it('treats an unlabelled dispatch as untrusted, and stamps that on the artifact', async () => {
    const mesh = buildMesh();
    const unlabelled = await mesh.dispatch({ from: 'agent:orchestrator', ...dispatch });
    expect(unlabelled.artifact.trustLabel).toBe('untrusted');
    expect(unlabelled.artifact.provenance.taint).toBe('untrusted');

    const untrusted = await mesh.dispatch({
      from: 'agent:orchestrator',
      skillId: 'collect',
      capability: 'research',
      payload: {},
      trustLabel: 'untrusted',
    });
    expect(untrusted.artifact.trustLabel).toBe('untrusted');
  });

  it('rejects untrusted input aimed at a privileged agent (Rule of Two)', async () => {
    const mesh = buildMesh();
    await expect(
      mesh.dispatch({
        from: 'agent:orchestrator',
        skillId: 'release',
        capability: 'deploy',
        payload: {},
        trustLabel: 'untrusted',
      }),
    ).rejects.toThrow(/untrusted payload to privileged agent/);
    expect(mesh.tasks().at(-1)?.state).toBe('rejected');
  });

  it('returns only independent reviewers (different model family, not the producer)', () => {
    const mesh = buildMesh();
    const reviewers = mesh.reviewersFor('agent:backend').map((card) => card.id);
    expect(reviewers).toContain('agent:critic');
    expect(reviewers).toContain('agent:red-team');
    expect(reviewers).not.toContain('agent:backend');
    expect(reviewers).not.toContain('agent:architect');
  });

  /**
   * R18–R20: trust is resolved, never declared. The old shape of these tests — a `trustLabel` the
   * caller asserts, plus an `allowRelabel` flag to override the refusal — is gone from the type
   * entirely, so a dispatcher cannot declare its own authority even by accident.
   */
  it('refuses a trusted claim that no provenance backs', async () => {
    const mesh = buildMesh();
    await expect(
      mesh.dispatch({ from: 'agent:orchestrator', ...dispatch, trustLabel: 'trusted' }),
    ).rejects.toThrow(/unsubstantiated trusted dispatch/);
    expect(mesh.tasks().at(-1)?.state).toBe('rejected');
  });

  /**
   * The state this test used to assert — a mesh built with no provenance resolver at all — is now
   * unrepresentable: `AgentMeshOptions.resolveProvenance` is a required field, so the boundary cannot
   * be constructed without a way to substantiate a claim. `NO_PROVENANCE` is the explicit no-store
   * choice, and the tests above and below are what it buys.
   */
  it('honours a trusted claim only against a provenance recorded as trusted', async () => {
    const substantiated = await buildMesh(provenanceBacked({ 'prov-ok': 'trusted' })).dispatch({
      from: 'agent:orchestrator',
      ...dispatch,
      trustLabel: 'trusted',
      provenanceId: 'prov-ok',
    });
    expect(substantiated.artifact.trustLabel).toBe('trusted');

    // A record saying untrusted, and a record the deployment has never seen, both read as untrusted.
    for (const provenanceId of ['prov-bad', 'prov-missing']) {
      const mesh = buildMesh(provenanceBacked({ 'prov-bad': 'untrusted' }));
      const downgraded = await mesh.dispatch({
        from: 'agent:orchestrator',
        ...dispatch,
        trustLabel: 'trusted',
        provenanceId,
      });
      expect(downgraded.artifact.trustLabel).toBe('untrusted');
    }
  });
});
