import { describe, expect, it } from 'vitest';

import { AgentMesh } from './mesh.js';
import type { AgentMeshOptions, MeshAuthorizeRequest, MeshAuthorizer } from './mesh.js';
import type { AgentCard, PolicyBinding } from './types.js';

/**
 * A mesh stage's authority is the **card's** declaration, not the label the dispatcher supplied.
 *
 * These tests are about that seam only: what the mesh asks policy about, what it refuses before the
 * agent runs, and that a refusal costs no agent call. Trust and the Rule of Two have their own suites.
 */
const ORCHESTRATOR = 'agent:orchestrator';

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

function skill(id: string, authorization?: PolicyBinding) {
  return {
    id,
    description: id,
    inputSchema: '{}',
    outputSchema: '{}',
    ...(authorization === undefined ? {} : { authorization }),
  };
}

const orchestratorCard = card({
  id: ORCHESTRATOR,
  role: 'orchestrator',
  modelFamily: 'family-orchestrator',
});

/** A producer: not privileged, so nothing here is refused by the Rule of Two instead. */
const coder = card({
  id: 'agent:backend',
  role: 'backend',
  modelFamily: 'family-a',
  capabilities: ['implement-api'],
  skills: [skill('build-api', { action: 'write', resource: 'workspace' })],
});

/** A capability whose skill says nothing about what it does: the missing-binding case. */
const unbound = card({
  id: 'agent:frontend',
  role: 'frontend',
  modelFamily: 'family-b',
  capabilities: ['build-ui'],
  skills: [skill('build-ui')],
});

/** A privileged agent, so a forged label aimed at it is the shape worth refusing. */
const devops = card({
  id: 'agent:devops',
  role: 'devops',
  modelFamily: 'family-b',
  capabilities: ['deploy'],
  skills: [skill('release', { action: 'release', resource: 'environment:release' })],
});

interface Harness {
  mesh: AgentMesh;
  asks: MeshAuthorizeRequest[];
  calls: string[];
}

function harness(
  options: {
    cards?: AgentCard[];
    decide?: MeshAuthorizer;
  } = {},
): Harness {
  const asks: MeshAuthorizeRequest[] = [];
  const calls: string[] = [];
  const meshOptions: AgentMeshOptions = {
    resolveProvenance: (provenanceId) =>
      Promise.resolve(provenanceId === 'prov-ok' ? 'trusted' : null),
    authorize:
      options.decide ??
      ((request) => {
        asks.push(request);
        return { result: 'allow', reason: 'allowed by the test authorizer' };
      }),
  };
  const mesh = new AgentMesh(ORCHESTRATOR, undefined, meshOptions);
  for (const entry of options.cards ?? [orchestratorCard, coder, unbound, devops]) {
    mesh.register({
      card: entry,
      handle: (skillId) => {
        calls.push(`${entry.id}:${skillId}`);
        return Promise.resolve({ ok: true });
      },
    });
  }
  return { mesh, asks, calls };
}

describe('the mesh reads a stage binding from the card', () => {
  it('reports the declared binding for a capability and skill, and nothing for an unknown one', () => {
    const { mesh } = harness();
    expect(mesh.requiredAuthorization('implement-api', 'build-api')).toEqual({
      action: 'write',
      resource: 'workspace',
    });
    expect(mesh.requiredAuthorization('implement-api', 'not-a-skill')).toBeUndefined();
    expect(mesh.requiredAuthorization('not-a-capability', 'build-api')).toBeUndefined();
    // A skill that declares nothing reports nothing: the caller cannot fill the gap.
    expect(mesh.requiredAuthorization('build-ui', 'build-ui')).toBeUndefined();
  });

  it('authorizes the card’s binding and dispatches when the stage names the same one', async () => {
    const { mesh, asks, calls } = harness();

    const handoff = await mesh.dispatch({
      from: ORCHESTRATOR,
      capability: 'implement-api',
      skillId: 'build-api',
      payload: {},
      authorization: { action: 'write', resource: 'workspace' },
    });

    expect(calls).toEqual(['agent:backend:build-api']);
    expect(handoff.task.state).toBe('completed');
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({ actor: ORCHESTRATOR, action: 'write', resource: 'workspace' });
  });

  it('asks about the card’s binding even when the stage names none', async () => {
    const { mesh, asks, calls } = harness();

    await mesh.dispatch({ from: ORCHESTRATOR, capability: 'implement-api', skillId: 'build-api', payload: {} });

    expect(calls).toHaveLength(1);
    expect(asks[0]).toMatchObject({ action: 'write', resource: 'workspace' });
  });
});

describe('a forged or missing binding is refused before any agent runs', () => {
  it('refuses a stage that renames the card’s binding to a cheaper operation', async () => {
    const { mesh, asks, calls } = harness();

    await expect(
      mesh.dispatch({
        from: ORCHESTRATOR,
        capability: 'implement-api',
        skillId: 'build-api',
        payload: {},
        // A write on the workspace presented as a read: the shape a forged label takes.
        authorization: { action: 'read', resource: 'workspace' },
      }),
    ).rejects.toThrow(/forged policy binding/);

    expect(calls).toEqual([]);
    // Policy is not even consulted: the claim could never have been dispatched.
    expect(asks).toEqual([]);
    expect(mesh.tasks().at(-1)?.state).toBe('rejected');
  });

  it('refuses a privileged skill renamed as a cheap read, before the deploy agent runs', async () => {
    const { mesh, calls } = harness();

    await expect(
      mesh.dispatch({
        from: ORCHESTRATOR,
        capability: 'deploy',
        skillId: 'release',
        payload: {},
        trustLabel: 'trusted',
        provenanceId: 'prov-ok',
        authorization: { action: 'read', resource: 'artifact:review' },
      }),
    ).rejects.toThrow(/forged policy binding/);

    expect(calls).toEqual([]);
    expect(mesh.tasks().at(-1)?.state).toBe('rejected');
  });

  it('refuses a capability whose card declares no binding', async () => {
    const { mesh, asks, calls } = harness();

    await expect(
      mesh.dispatch({ from: ORCHESTRATOR, capability: 'build-ui', skillId: 'build-ui', payload: {} }),
    ).rejects.toThrow(/missing policy binding/);

    expect(calls).toEqual([]);
    expect(asks).toEqual([]);
    expect(mesh.tasks().at(-1)?.state).toBe('rejected');
  });

  it('refuses an empty binding rather than asking policy about an empty action', async () => {
    const blank = card({
      id: 'agent:analyst',
      role: 'analyst',
      modelFamily: 'family-a',
      capabilities: ['score'],
      skills: [skill('score', { action: '  ', resource: '' })],
    });
    const { mesh, asks, calls } = harness({ cards: [orchestratorCard, blank] });

    await expect(
      mesh.dispatch({ from: ORCHESTRATOR, capability: 'score', skillId: 'score', payload: {} }),
    ).rejects.toThrow(/malformed policy binding/);

    expect(calls).toEqual([]);
    expect(asks).toEqual([]);
  });
});

describe('policy refuses the card’s operation before the agent runs', () => {
  it('does not dispatch when the decision about the declared binding is a denial', async () => {
    const asked: MeshAuthorizeRequest[] = [];
    const { mesh, calls } = harness({
      decide: (request) => {
        asked.push(request);
        return { result: 'deny', reason: 'write is not on the allowlist' };
      },
    });

    await expect(
      mesh.dispatch({ from: ORCHESTRATOR, capability: 'implement-api', skillId: 'build-api', payload: {} }),
    ).rejects.toThrow(/policy deny for write on workspace/);

    expect(asked).toHaveLength(1);
    expect(calls).toEqual([]);
    expect(mesh.tasks().at(-1)?.state).toBe('rejected');
  });

  it('treats a hold for a human as a refusal, because the mesh has no inbox to hold it in', async () => {
    const { mesh, calls } = harness({
      decide: () => ({ result: 'require_approval', reason: 'write needs a human' }),
    });

    await expect(
      mesh.dispatch({ from: ORCHESTRATOR, capability: 'implement-api', skillId: 'build-api', payload: {} }),
    ).rejects.toThrow(/policy require_approval/);

    expect(calls).toEqual([]);
  });
});
