import { describe, expect, it } from 'vitest';

import { DefaultModelGateway, InMemoryCostLedger } from '@buildasaas/model-gateway';
import type { ProviderAdapter, ProviderCompletionRequest } from '@buildasaas/model-gateway';

import { AgentMesh, Orchestrator, throwIfAborted } from './index.js';
import type { Verifier } from './adversarial.js';
import type { AgentMeshOptions, MeshAuthorizer } from './mesh.js';
import type { AgentCard } from './types.js';

/**
 * A canceled mesh run stops the dispatch that is in flight and starts nothing after it.
 *
 * The bound under test is the abort event, not the end of the agent's call: a worker that ignores the
 * signal is **not waited for**, which is what makes a hanging agent a bounded case rather than a hang.
 * Every test here fails on its own timeout if the mesh merely awaits `handle`.
 */
const ORCHESTRATOR = 'agent:orchestrator';
const ALLOW: MeshAuthorizer = () => ({ result: 'allow', reason: 'allowed by the test authorizer' });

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

function binding(action: string, resource: string) {
  return { id: 'build-api', description: 'build', inputSchema: '{}', outputSchema: '{}', authorization: { action, resource } };
}

const orchestratorCard = card({ id: ORCHESTRATOR, role: 'orchestrator', modelFamily: 'family-orchestrator' });
const coder = card({
  id: 'agent:backend',
  role: 'backend',
  modelFamily: 'family-a',
  capabilities: ['implement-api'],
  skills: [binding('write', 'workspace')],
});
const critic = card({
  id: 'agent:critic',
  role: 'critic',
  modelFamily: 'family-c',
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
});

function options(): AgentMeshOptions {
  return { resolveProvenance: () => Promise.resolve(null), authorize: ALLOW };
}

/** A promise that never settles on its own: only the caller can stop waiting for it. */
function hang(): Promise<never> {
  return new Promise<never>(() => undefined);
}

/** A one-shot latch, so a test can commit an abort while a call is unambiguously in flight. */
function promiseSignal(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe('a mesh dispatch aborts in flight', () => {
  it('settles a hung agent at the abort, records the task canceled and fabricates no artifact', async () => {
    const mesh = new AgentMesh(ORCHESTRATOR, undefined, options());
    let calls = 0;
    for (const entry of [orchestratorCard, coder]) {
      mesh.register({
        card: entry,
        handle: () => {
          calls += 1;
          // Deliberately ignores the signal: the mesh must stop waiting anyway.
          return hang();
        },
      });
    }
    const controller = new AbortController();

    const dispatch = mesh.dispatch({
      from: ORCHESTRATOR,
      capability: 'implement-api',
      skillId: 'build-api',
      payload: {},
      signal: controller.signal,
    });
    // The rejection is the subject of the test, handled below; settled last so it is not unhandled.
    dispatch.catch(() => undefined);

    const cancelAt = Date.now();
    controller.abort(new Error('the operator stopped the run'));

    await expect(dispatch).rejects.toThrow(/the operator stopped the run/);
    const settledAt = Date.now();

    // The bound: the abort event itself, with headroom for a loaded machine — not the agent's promise.
    expect(settledAt - cancelAt).toBeLessThanOrEqual(250);
    expect(calls).toBe(1);
    const task = mesh.tasks().at(-1);
    expect(task?.state).toBe('canceled');
    expect(task?.artifacts).toEqual([]);
    expect(task?.error).toContain('the operator stopped the run');
  });

  it('hands the worker the same signal, so its model call stops too, and does not retry it', async () => {
    const providerSignals: (AbortSignal | undefined)[] = [];
    const adapter: ProviderAdapter = {
      id: 'local',
      complete: (input: ProviderCompletionRequest) => {
        providerSignals.push(input.signal);
        return hang();
      },
      embed: () => Promise.reject(new Error('no embeddings in this fixture')),
    };
    const gateway = new DefaultModelGateway({
      providers: { local: adapter },
      routes: { S: [{ provider: 'local', model: 'fake-model' }] },
      ledger: new InMemoryCostLedger(),
    });

    const mesh = new AgentMesh(ORCHESTRATOR, undefined, options());
    mesh.register({ card: orchestratorCard, handle: () => Promise.resolve(null) });
    const providerStarted = promiseSignal();
    mesh.register({
      card: coder,
      handle: async (_skillId, _payload, _task, dispatchOptions) => {
        const call = gateway.complete({
          tier: 'S',
          prompt: 'never answered',
          ...(dispatchOptions?.signal === undefined ? {} : { signal: dispatchOptions.signal }),
        });
        // Expected to reject once the abort fires; handled here so nothing is left unhandled.
        call.catch(() => undefined);
        providerStarted.resolve();
        return call;
      },
    });

    const controller = new AbortController();
    const dispatch = mesh.dispatch({
      from: ORCHESTRATOR,
      capability: 'implement-api',
      skillId: 'build-api',
      payload: {},
      signal: controller.signal,
    });
    const settled = expect(dispatch).rejects.toThrow(/canceled while the model was thinking/);

    // The call is unambiguously in flight before the operator's stop lands.
    await providerStarted.promise;
    controller.abort(new Error('canceled while the model was thinking'));
    await settled;

    // One attempt: an aborted call is not retried, does not fall back to another provider, and the
    // provider saw the same signal the run was canceled with.
    expect(providerSignals).toHaveLength(1);
    expect(providerSignals[0]).toBe(controller.signal);
    expect(controller.signal.aborted).toBe(true);
    expect(mesh.tasks().at(-1)?.state).toBe('canceled');
  });

  it('starts nothing, and records nothing, when the run was already canceled', async () => {
    const mesh = new AgentMesh(ORCHESTRATOR, undefined, options());
    let calls = 0;
    for (const entry of [orchestratorCard, coder]) {
      mesh.register({
        card: entry,
        handle: () => {
          calls += 1;
          return Promise.resolve({ ok: true });
        },
      });
    }
    const controller = new AbortController();
    controller.abort(new Error('canceled before dispatch'));

    await expect(
      mesh.dispatch({
        from: ORCHESTRATOR,
        capability: 'implement-api',
        skillId: 'build-api',
        payload: {},
        signal: controller.signal,
      }),
    ).rejects.toThrow(/canceled before dispatch/);

    expect(calls).toBe(0);
    // No task at all: there was no in-flight work to describe, so none is invented.
    expect(mesh.tasks()).toEqual([]);
  });

  it('is unchanged when the caller has no cancellation to report', async () => {
    const mesh = new AgentMesh(ORCHESTRATOR, undefined, options());
    for (const entry of [orchestratorCard, coder]) {
      mesh.register({ card: entry, handle: () => Promise.resolve({ ok: true }) });
    }

    const handoff = await mesh.dispatch({
      from: ORCHESTRATOR,
      capability: 'implement-api',
      skillId: 'build-api',
      payload: {},
    });

    expect(handoff.task.state).toBe('completed');
    expect(handoff.task.artifacts).toHaveLength(1);
  });
});

/**
 * The round after the producer's turn: an aborted stage must not commission a review, and must not
 * fall back to the orchestrator's own (model-backed) verifier either. That fallback is the trap — it
 * is exactly what a dispatch failure normally does.
 */
describe('no review round starts after an abort', () => {
  function countingVerifier(): { verifier: Verifier; calls: () => number } {
    let calls = 0;
    return {
      verifier: {
        distribution: (_id, _content, _criterion, granularity) => {
          calls += 1;
          return Promise.resolve(new Array<number>(granularity).fill(1 / granularity));
        },
      },
      calls: () => calls,
    };
  }

  it('dispatches no reviewer and makes no verifier call when the producer is aborted', async () => {
    const { verifier, calls: verifierCalls } = countingVerifier();
    const dispatched: string[] = [];
    const producerStarted = promiseSignal();
    const mesh = new AgentMesh(ORCHESTRATOR, undefined, options());
    mesh.register({ card: orchestratorCard, handle: () => Promise.resolve(null) });
    mesh.register({
      card: coder,
      handle: (skillId) => {
        dispatched.push(`agent:backend:${skillId}`);
        producerStarted.resolve();
        // Ignores the signal: the mesh stops waiting, and the round must stop with it.
        return hang();
      },
    });
    mesh.register({
      card: critic,
      handle: (skillId) => {
        dispatched.push(`agent:critic:${skillId}`);
        return Promise.resolve({ score: 0.9 });
      },
    });

    const orchestrator = new Orchestrator(mesh, verifier);
    const controller = new AbortController();
    const stage = orchestrator.runStage({
      id: 'build-api',
      capability: 'implement-api',
      skillId: 'build-api',
      payload: {},
      authorization: { action: 'write', resource: 'workspace' },
      signal: controller.signal,
    });
    const settled = expect(stage).rejects.toThrow(/canceled during the producer/);

    await producerStarted.promise;
    controller.abort(new Error('canceled during the producer'));
    await settled;

    expect(dispatched).toEqual(['agent:backend:build-api']);
    expect(verifierCalls()).toBe(0);
    expect(mesh.tasks().map((task) => task.state)).toEqual(['canceled']);
  });

  it('refuses to begin the round when the stage arrives already canceled', async () => {
    const { verifier, calls: verifierCalls } = countingVerifier();
    const dispatched: string[] = [];
    const mesh = new AgentMesh(ORCHESTRATOR, undefined, options());
    mesh.register({ card: orchestratorCard, handle: () => Promise.resolve(null) });
    mesh.register({
      card: coder,
      handle: (skillId) => {
        dispatched.push(skillId);
        return Promise.resolve({ ok: true });
      },
    });
    mesh.register({ card: critic, handle: () => Promise.resolve({ score: 0.9 }) });

    const orchestrator = new Orchestrator(mesh, verifier);
    const controller = new AbortController();
    controller.abort(new Error('canceled before the stage'));

    await expect(
      orchestrator.runStage({
        id: 'build-api',
        capability: 'implement-api',
        skillId: 'build-api',
        payload: {},
        signal: controller.signal,
      }),
    ).rejects.toThrow(/aborted/);

    expect(dispatched).toEqual([]);
    expect(verifierCalls()).toBe(0);
    expect(mesh.tasks()).toEqual([]);
  });
});

describe('throwIfAborted', () => {
  it('is silent for a live signal or none, and refuses with the cancellation’s own reason', () => {
    expect(() => {
      throwIfAborted(undefined, 'x');
    }).not.toThrow();
    expect(() => {
      throwIfAborted(new AbortController().signal, 'x');
    }).not.toThrow();

    const controller = new AbortController();
    controller.abort(new Error('reason from the run'));
    expect(() => {
      throwIfAborted(controller.signal, 'the review');
    }).toThrow('the review was aborted: reason from the run');
  });
});
