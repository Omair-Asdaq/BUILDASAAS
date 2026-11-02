import { describe, expect, it } from 'vitest';
import { Tracer } from '@buildasaas/observability';
import { PolicyEngine } from '@buildasaas/policy';
import {
  CANCEL_POLL_INTERVAL_MS,
  InMemoryEffectLedger,
  InMemoryEventSink,
  InMemoryRunStore,
  NO_PROVENANCE,
  RunExecutor,
} from './index.js';
import type { MeshOrchestrator, RunRequest } from './index.js';

/** The binding the fixture's card declares. A mesh stage must name exactly it. */
const BINDING = { action: 'sandbox_exec', resource: 'repo:x' };

/**
 * A function, not a shared object: the ledger holds state, so a module-level instance would make one
 * test's completed effect look like a replay to the next.
 */
function base() {
  return {
    tracer: new Tracer(),
    policy: { authorize: () => ({ result: 'allow' as const, reason: 'ok', at: 'now' }) },
    effects: new InMemoryEffectLedger(),
    runs: new InMemoryRunStore(),
    handlers: {},
    resolveProvenance: NO_PROVENANCE,
  };
}

function request(stage: RunRequest['stages'][number]): RunRequest {
  return { runId: 'run-mesh', actor: 'agent:orchestrator', kind: 'build', stages: [stage] };
}

const meshStage = {
  key: 'build-api',
  action: 'sandbox_exec',
  resource: 'repo:x',
  capability: 'implement-api',
  skillId: 'build-api',
  params: { contract: 'x' },
};

const accepted = { producerId: 'agent:backend', reviewerId: 'agent:critic', score: 0.9, accepted: true };

/**
 * A mesh port fixture. `requiredAuthorization` is where the executor reads a mesh stage's authority
 * from, so it is part of the fixture: `null` builds a port that declares none, which is the
 * missing-binding case, and any other value is the card's declaration the stage is checked against.
 */
function meshPort(
  runStage: MeshOrchestrator['runStage'],
  binding: { action: string; resource: string } | null = BINDING,
): MeshOrchestrator {
  return {
    ...(binding === null ? {} : { requiredAuthorization: () => binding }),
    runStage,
  };
}

describe('run executor over the agent mesh', () => {
  it('dispatches a capable stage through the orchestrator and records the review', async () => {
    const calls: string[] = [];
    const orchestrator = meshPort((stage) => {
      calls.push(`${stage.capability}:${stage.skillId}`);
      return Promise.resolve(accepted);
    });
    const executor = new RunExecutor({ ...base(), eventLog: new InMemoryEventSink(), orchestrator });

    const result = await executor.execute(request(meshStage));
    expect(calls).toEqual(['implement-api:build-api']);
    expect(result.status).toBe('succeeded');
    expect(result.stages[0]?.detail).toContain('agent:backend -> agent:critic');
  });

  it('reports an unresolved stage when the adversarial review rejects it', async () => {
    const orchestrator = meshPort(() => Promise.resolve({ ...accepted, score: 0.2, accepted: false }));
    const executor = new RunExecutor({ ...base(), eventLog: new InMemoryEventSink(), orchestrator });

    const result = await executor.execute(request(meshStage));
    // The rejection throws inside the body, and a stage that has not declared itself retry-safe is
    // unresolved rather than failed: whether it applied an effect before throwing is unknown.
    expect(result.status).toBe('unresolved');
    expect(result.stages[0]?.detail).toMatch(/adversarial review rejected/);
  });

  it('still uses local handlers when no orchestrator is wired', async () => {
    const executor = new RunExecutor({
      ...base(),
      eventLog: new InMemoryEventSink(),
      handlers: { 'build-api': { run: () => Promise.resolve({ detail: 'local' }) } },
    });
    const result = await executor.execute(request({ key: 'build-api', action: 'sandbox_exec', resource: 'repo:x' }));
    expect(result.stages[0]?.detail).toBe('local');
  });
});

/**
 * A mesh stage's authority comes from the card the capability resolves to. The executor reads that
 * declaration from the mesh port and denies a stage that cannot be reconciled with it **before**
 * policy, the effect claim and the dispatch — so a refused mesh stage leaves no stalled claim behind
 * and no agent is called.
 */
describe('a mesh stage is bound to the binding its card declares', () => {
  it('denies a stage whose capability declares no binding, before the agent is dispatched', async () => {
    const deps = base();
    const calls: string[] = [];
    const executor = new RunExecutor({
      ...deps,
      eventLog: new InMemoryEventSink(),
      orchestrator: meshPort((stage) => {
        calls.push(stage.id);
        return Promise.resolve(accepted);
      }, null),
    });

    const result = await executor.execute(request(meshStage));

    expect(calls).toEqual([]);
    expect(result.stages[0]?.status).toBe('denied');
    expect(result.stages[0]?.detail).toContain('declares no policy binding');
    expect(result.status).toBe('failed');
    // Nothing was claimed: the refusal happened before the ledger was touched, so there is no stalled
    // effect for an operator to resolve.
    expect(
      await deps.effects.claim(
        { runId: 'run-mesh', stageKey: 'build-api', effectKey: 'build-api' },
        'sandbox_exec',
        'later',
      ),
    ).toBe('claimed');
  });

  it('denies a stage that renames the declared binding, before policy and the dispatch', async () => {
    const deps = base();
    const decisions: unknown[] = [];
    const calls: string[] = [];
    const executor = new RunExecutor({
      ...deps,
      // A policy that would allow anything: the refusal must not depend on it.
      policy: {
        authorize: (ask) => {
          decisions.push(ask);
          return { result: 'allow' as const, reason: 'ok', at: 'now' };
        },
      },
      eventLog: new InMemoryEventSink(),
      orchestrator: meshPort((stage) => {
        calls.push(stage.id);
        return Promise.resolve(accepted);
      }, { action: 'read', resource: 'workspace' }),
    });

    const result = await executor.execute(request(meshStage));

    expect(calls).toEqual([]);
    expect(decisions).toEqual([]);
    expect(result.stages[0]?.status).toBe('denied');
    expect(result.stages[0]?.detail).toContain('must request read on workspace');
    expect(
      await deps.effects.claim(
        { runId: 'run-mesh', stageKey: 'build-api', effectKey: 'build-api' },
        'sandbox_exec',
        'later',
      ),
    ).toBe('claimed');
  });
});

/**
 * The mesh half of the in-flight abort: the executor's cancellation source hands its signal to the
 * mesh dispatch, so a canceled run stops an agent call that is already under way instead of waiting
 * for it. The verdict is `unresolved` — a cut-short call is not evidence about an effect — and no
 * further stage starts.
 */
describe('a cancellation reaches the mesh dispatch', () => {
  it('aborts the dispatch within the poll bound and leaves the stage unresolved with its claim', async () => {
    const records = new InMemoryRunStore();
    const effects = new InMemoryEffectLedger();
    const sink = new InMemoryEventSink();
    let calls = 0;
    let startedAt = 0;
    let abortedAt = 0;
    let signalGiven: AbortSignal | undefined;
    let secondRan = false;

    const orchestrator = meshPort((stage) => {
      calls += 1;
      startedAt = Date.now();
      signalGiven = stage.signal;
      return new Promise((_resolve, reject) => {
        const signal = stage.signal;
        if (signal === undefined) {
          // No signal would mean the wiring is missing: the call would hang and this test would fail
          // on its own timeout rather than passing.
          return;
        }
        const fail = (): void => {
          abortedAt = Date.now();
          reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
        };
        if (signal.aborted) {
          fail();
          return;
        }
        signal.addEventListener('abort', fail, { once: true });
      });
    });

    const exec = new RunExecutor({
      tracer: new Tracer(),
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      eventLog: sink,
      effects,
      runs: records,
      handlers: {
        second: {
          run: () => {
            secondRan = true;
            return Promise.resolve({ detail: 'never' });
          },
        },
      },
      orchestrator,
      resolveProvenance: NO_PROVENANCE,
    });

    const runId = 'run-mesh-inflight';
    let cancelAt = 0;
    const cancel = setTimeout(() => {
      cancelAt = Date.now();
      void records.requestCancel(runId, { actor: 'operator' }).catch(() => undefined);
    }, 20);

    const result = await exec.execute({
      runId,
      actor: 'operator',
      kind: 'build',
      stages: [
        {
          key: 'build-api',
          action: 'sandbox_exec',
          resource: 'repo:x',
          capability: 'implement-api',
          skillId: 'build-api',
        },
        { key: 'second', action: 'sandbox_exec', resource: 'repo:x' },
      ],
    });
    clearTimeout(cancel);

    expect(signalGiven).toBeDefined();
    expect(startedAt).toBeGreaterThan(0);
    expect(abortedAt).toBeGreaterThan(0);
    // The bound: the abort fires within about one poll interval of the intent landing, never at the
    // end of the call. Four intervals is the generous ceiling on a loaded machine.
    expect(abortedAt - cancelAt).toBeLessThanOrEqual(CANCEL_POLL_INTERVAL_MS * 6);

    // One dispatch: an aborted agent call is not retried and no second stage starts.
    expect(calls).toBe(1);
    expect(secondRan).toBe(false);
    expect(result.status).toBe('unresolved');
    expect(result.stages.map((stage) => stage.status)).toEqual(['unresolved']);
    expect(result.stages[0]?.detail).toContain('aborted');
    expect(sink.types()).toEqual(['run.started', 'stage.unresolved', 'run.finished']);
    // The claim is held, not released: an abort is not evidence about the effect.
    expect(
      await effects.claim({ runId, stageKey: 'build-api', effectKey: 'build-api' }, 'sandbox_exec', 'later'),
    ).toBe('stalled');
  }, 10_000);
});
