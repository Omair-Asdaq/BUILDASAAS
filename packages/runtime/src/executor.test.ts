import { describe, expect, it, vi } from 'vitest';
import { InMemoryKnowledgeStore, MemoryGovernor } from '@buildasaas/memory';
import { PolicyEngine } from '@buildasaas/policy';
import { Tracer } from '@buildasaas/observability';
import type { Trace } from '@buildasaas/observability';
import type { PolicyResult, TrustLabel } from '@buildasaas/shared-types';

import {
  CANCEL_POLL_INTERVAL_MS,
  InMemoryEffectLedger,
  InMemoryEventSink,
  InMemoryRunStore,
  NO_PROVENANCE,
  RunExecutor,
  coveredByStageApproval,
} from './index.js';
import { StageOutcome } from './stage-outcome.js';
import type {
  ApprovalHandoff,
  Authorizer,
  EffectLedger,
  MeshOrchestrator,
  RunRequest,
  RunStore,
  StageBinding,
  StageContext,
  StageHandler,
  StageSpec,
} from './index.js';

function handler(detail: string): StageHandler {
  return { run: () => Promise.resolve({ detail }) };
}

function executor(options: {
  policy: PolicyEngine;
  handlers: Record<string, StageHandler>;
  /** Provenance records the deployment can substantiate a `trusted` claim against (R18–R20). */
  provenance?: Record<string, TrustLabel>;
  approvals?: ApprovalHandoff;
}): { executor: RunExecutor; sink: InMemoryEventSink } {
  const sink = new InMemoryEventSink();
  const provenance = options.provenance;
  return {
    sink,
    executor: new RunExecutor({
      tracer: new Tracer(),
      policy: options.policy,
      eventLog: sink,
      effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(),
      handlers: options.handlers,
      resolveProvenance:
        provenance === undefined
          ? NO_PROVENANCE
          : (id: string) => Promise.resolve(provenance[id] ?? null),
      ...(options.approvals === undefined ? {} : { approvals: options.approvals }),
    }),
  };
}

/** An inbox whose operator answers every raised approval with `outcome`; each question is recorded. */
function inbox(outcome: 'approved' | 'denied' | 'edited' | 'escalated', actor = 'ops') {
  const raised: { stageId: string; gateKey: string; operations: string[]; evidence?: string[] }[] = [];
  const approvals: ApprovalHandoff = {
    raise: (input) => {
      raised.push({
        stageId: input.stageId,
        gateKey: input.gateKey,
        operations: input.operations,
        ...(input.evidence === undefined ? {} : { evidence: input.evidence }),
      });
      return Promise.resolve({ record: { outcome, actor } });
    },
  };
  return { raised, approvals };
}

/** An inbox whose operator answers each question in turn; a question left over stays undecided. */
function answered(...outcomes: ('approved' | 'denied')[]) {
  const raised: { stageId: string; gateKey: string; operations: string[] }[] = [];
  let index = 0;
  const approvals: ApprovalHandoff = {
    raise: (input) => {
      raised.push({
        stageId: input.stageId,
        gateKey: input.gateKey,
        operations: input.operations,
      });
      const outcome = outcomes[index] ?? 'escalated';
      index += 1;
      return Promise.resolve({ record: { outcome, actor: 'ops' } });
    },
  };
  return { raised, approvals };
}

const request: RunRequest = {
  runId: 'run-1',
  actor: 'agent:devops',
  kind: 'build',
  stages: [{ key: 'scaffold', action: 'sandbox_exec', resource: 'repo:x' }],
};

describe('run executor', () => {
  it('refuses an unbound delivery before any run read, write, event or handler', async () => {
    const runs = new InMemoryRunStore();
    runs.runs.set(request.runId, { status: 'pending' });
    const start = vi.spyOn(runs, 'start');
    const finish = vi.spyOn(runs, 'finish');
    const cancellation = vi.spyOn(runs, 'cancelRequested');
    const sink = new InMemoryEventSink();
    const body = vi.fn(() => Promise.resolve({ detail: 'must not run' }));
    const exec = new RunExecutor({ tracer: new Tracer(), runs, eventLog: sink,
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }), effects: new InMemoryEffectLedger(),
      handlers: { scaffold: { run: body } }, resolveProvenance: NO_PROVENANCE,
      boundStart: () => Promise.resolve('refused') });
    await expect(exec.execute(request)).rejects.toThrow(/delivery refused/);
    expect({ start: start.mock.calls.length, finish: finish.mock.calls.length,
      cancellation: cancellation.mock.calls.length, events: sink.types(), body: body.mock.calls.length,
      status: runs.runs.get(request.runId)?.status }).toEqual({ start: 0, finish: 0, cancellation: 0,
      events: [], body: 0, status: 'pending' });
  });

  it('returns a bound pending cancellation without starting or emitting a second event', async () => {
    const runs = new InMemoryRunStore();
    const start = vi.spyOn(runs, 'start');
    const finish = vi.spyOn(runs, 'finish');
    const sink = new InMemoryEventSink();
    const exec = new RunExecutor({ tracer: new Tracer(), runs, eventLog: sink,
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }), effects: new InMemoryEffectLedger(),
      handlers: { scaffold: handler('must not run') }, resolveProvenance: NO_PROVENANCE,
      boundStart: () => Promise.resolve('canceled') });
    expect((await exec.execute(request)).status).toBe('canceled');
    expect({ start: start.mock.calls.length, finish: finish.mock.calls.length, events: sink.types() })
      .toEqual({ start: 0, finish: 0, events: [] });
  });

  it('uses the bound start exactly once for an accepted delivery', async () => {
    const runs = new InMemoryRunStore();
    const start = vi.spyOn(runs, 'start');
    const sink = new InMemoryEventSink();
    const exec = new RunExecutor({ tracer: new Tracer(), runs, eventLog: sink,
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }), effects: new InMemoryEffectLedger(),
      handlers: { scaffold: handler('done') }, resolveProvenance: NO_PROVENANCE,
      boundStart: async (input, attempt) => { await runs.start(input.runId, attempt); return 'started'; } });
    expect((await exec.execute(request, { attempt: 2 })).status).toBe('succeeded');
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(request.runId, 2);
  });

  it('uses the bound terminal boundary without separately appending a terminal event', async () => {
    const runs = new InMemoryRunStore();
    const sink = new InMemoryEventSink();
    const boundFinish = vi.fn(async (input: RunRequest, status: 'succeeded' | 'failed' | 'unresolved' | 'canceled', reason?: string) => {
      await runs.finish(input.runId, status, reason);
    });
    const exec = new RunExecutor({ tracer: new Tracer(), runs, eventLog: sink,
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }), effects: new InMemoryEffectLedger(),
      handlers: { scaffold: handler('done') }, resolveProvenance: NO_PROVENANCE,
      boundStart: async (input, attempt) => { await runs.start(input.runId, attempt); return 'started'; }, boundFinish });
    expect((await exec.execute(request, { attempt: 2 })).status).toBe('succeeded');
    expect(boundFinish).toHaveBeenCalledTimes(1);
    expect(boundFinish).toHaveBeenCalledWith(request, 'succeeded', undefined, 2);
    expect(sink.types()).toEqual(['run.started', 'stage.succeeded']);
  });

  it('does not fall back to an unbound finish when the bound terminal boundary fails', async () => {
    const runs = new InMemoryRunStore();
    const unboundFinish = vi.spyOn(runs, 'finish');
    const exec = new RunExecutor({ tracer: new Tracer(), runs, eventLog: new InMemoryEventSink(),
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }), effects: new InMemoryEffectLedger(),
      handlers: { scaffold: handler('done') }, resolveProvenance: NO_PROVENANCE,
      boundStart: async (input, attempt) => { await runs.start(input.runId, attempt); return 'started'; },
      boundFinish: () => Promise.reject(new Error('fixture audit failure')) });
    await expect(exec.execute(request)).rejects.toThrow('fixture audit failure');
    expect(unboundFinish).not.toHaveBeenCalled();
    expect(runs.runs.get(request.runId)?.status).toBe('running');
  });

  it('preserves the start error when the pre-start cancellation boundary refuses', async () => {
    const runs = new InMemoryRunStore();
    vi.spyOn(runs, 'start').mockRejectedValue(new Error('start unavailable'));
    const atomicFinish = vi.fn().mockRejectedValue(new Error('not a pending cancellation'));
    const exec = new RunExecutor({ tracer: new Tracer(), runs, eventLog: new InMemoryEventSink(),
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }), effects: new InMemoryEffectLedger(),
      handlers: { scaffold: handler('must not run') }, resolveProvenance: NO_PROVENANCE, atomicFinish });
    await expect(exec.execute(request)).rejects.toThrow('start unavailable');
    expect(atomicFinish).toHaveBeenCalledOnce();
    expect(atomicFinish).toHaveBeenCalledWith(request, 'canceled', expect.any(String), undefined, true);
  });

  it('passes previously successful stage keys to the next handler', async () => {
    let prior: readonly string[] | undefined;
    const { executor: exec } = executor({ policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      handlers: { first: handler('done'), second: { run: (context) => {
        prior = context.completedStageKeys;
        return Promise.resolve({ detail: 'done' });
      } } } });
    const result = await exec.execute({ ...request, stages: [
      { key: 'first', action: 'sandbox_exec', resource: 'repo:x' },
      { key: 'second', action: 'sandbox_exec', resource: 'repo:x' },
    ] });
    expect(result.status).toBe('succeeded');
    expect(prior).toEqual(['first']);
  });
  it('rejects duplicate stage keys before running either stage', async () => {
    const calls: unknown[] = [];
    const { executor: exec } = executor({
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      handlers: { scaffold: { run: (context) => {
        calls.push(context.params.version);
        return Promise.resolve({ detail: 'done' });
      } } },
    });
    const pending = exec.execute({ ...request, stages: [
      { key: 'scaffold', action: 'sandbox_exec', resource: 'repo:x', params: { version: 1 } },
      { key: 'scaffold', action: 'sandbox_exec', resource: 'repo:x', params: { version: 2 } },
    ] });
    await expect(pending).rejects.toThrow(/duplicate stage key/);
    expect(calls).toEqual([]);
  });

  it('rejects an empty run before it writes state or events', async () => {
    const { executor: exec, sink } = executor({ policy: new PolicyEngine({ allowedActions: [] }), handlers: {} });
    await expect(exec.execute({ ...request, stages: [] })).rejects.toThrow(/at least one stage/);
    expect(sink.types()).toEqual([]);
  });

  it('does not change a stored run when an invalid duplicate delivery names it', async () => {
    const runs = new InMemoryRunStore();
    runs.runs.set(request.runId, { status: 'pending' });
    const sink = new InMemoryEventSink();
    const exec = new RunExecutor({ tracer: new Tracer(), policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      eventLog: sink, effects: new InMemoryEffectLedger(), runs, handlers: { scaffold: handler('done') },
      resolveProvenance: NO_PROVENANCE });
    await expect(exec.execute({ ...request, stages: [request.stages[0]!, request.stages[0]!] }))
      .rejects.toThrow(/duplicate stage key/);
    expect(runs.runs.get(request.runId)?.status).toBe('pending');
    expect(sink.types()).toEqual([]);
  });

  it('passes the successful claim owner to the handler as its fence token', async () => {
    let fenceToken: string | undefined;
    const stage: StageHandler = {
      run: (context) => {
        fenceToken = context.fenceToken;
        return Promise.resolve({ detail: 'ok' });
      },
    };
    const { executor: exec } = executor({
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      handlers: { scaffold: stage },
    });

    const result = await exec.execute(request);

    expect(result.status).toBe('succeeded');
    expect(fenceToken).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('does not report success when another actor already finalized the run', async () => {
    const runs = new InMemoryRunStore();
    const sink = new InMemoryEventSink();
    const exec = new RunExecutor({
      tracer: new Tracer(),
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      eventLog: sink,
      effects: new InMemoryEffectLedger(),
      runs,
      handlers: {
        scaffold: { run: async () => {
          await runs.finish(request.runId, 'unresolved', 'concurrent reconciliation');
          return { detail: 'completed after the other verdict' };
        } },
      },
      resolveProvenance: NO_PROVENANCE,
    });

    await expect(exec.execute(request)).rejects.toThrow(/cannot finish/i);
    expect(runs.runs.get(request.runId)?.status).toBe('unresolved');
    expect(sink.types()).not.toContain('run.finished');
  });

  it('executes an authorized run and records every hop', async () => {
    const { executor: exec, sink } = executor({
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      handlers: { scaffold: handler('scaffolded') },
    });

    const result = await exec.execute(request);
    expect(result.status).toBe('succeeded');
    expect(result.stages[0]).toMatchObject({
      key: 'scaffold',
      status: 'succeeded',
      detail: 'scaffolded',
    });
    expect(sink.types()).toEqual(['run.started', 'stage.succeeded', 'run.finished']);
  });

  it('denies an unauthorized action and stops the run', async () => {
    const { executor: exec, sink } = executor({
      policy: new PolicyEngine({ allowedActions: [] }),
      handlers: { scaffold: handler('should not run') },
    });

    const result = await exec.execute(request);
    expect(result.status).toBe('failed');
    expect(result.stages[0]?.status).toBe('denied');
    expect(sink.types()).toEqual(['run.started', 'stage.denied', 'run.finished']);
  });

  it('blocks on a stage requiring approval', async () => {
    const { executor: exec } = executor({
      policy: new PolicyEngine({ allowedActions: ['deploy'] }),
      handlers: { scaffold: handler('nope') },
      // A live-system action needs substantiated trust before the approval rule is reached (R18–R20).
      // The subject of this test is the approval gate, so the trust is supplied.
      provenance: { 'prov-1': 'trusted' },
    });

    const result = await exec.execute({
      ...request,
      stages: [
        {
          key: 'scaffold',
          action: 'deploy',
          resource: 'prod',
          trustLabel: 'trusted',
          provenanceId: 'prov-1',
        },
      ],
    });
    expect(result.stages[0]?.status).toBe('blocked');
  });

  it('asks the inbox for a stage the policy holds, and runs it once an operator approves', async () => {
    const { raised, approvals } = inbox('approved');
    const { executor: exec, sink } = executor({
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'], approvalThreshold: 'write' }),
      handlers: { scaffold: handler('scaffolded') },
      approvals,
    });

    const result = await exec.execute(request);

    expect(raised).toEqual([
      {
        stageId: 'scaffold',
        gateKey: 'policy',
        operations: [
          expect.stringMatching(/^sandbox_exec on repo:x \(stage scaffold; request [0-9a-f]{16}\)$/),
        ],
        evidence: ["write action 'sandbox_exec' is at or above the approval threshold (write)"],
      },
    ]);
    expect(result.status).toBe('succeeded');
    expect(result.stages[0]?.decision.reason).toMatch(/a recorded approval covers it/);
    expect(sink.types()).toEqual(['run.started', 'stage.succeeded', 'run.finished']);
  });

  it('binds a stage policy approval to the request params that raised it', async () => {
    const { raised, approvals } = inbox('approved');
    const { executor: exec } = executor({
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'], approvalThreshold: 'write' }),
      handlers: { scaffold: handler('ok') },
      approvals,
    });
    const run = (runId: string, file: string) =>
      exec.execute({
        runId,
        actor: 'operator',
        kind: 'build',
        stages: [{ key: 'scaffold', action: 'sandbox_exec', resource: 'repo:x', params: { file } }],
      });

    await run('run-a', 'a.ts');
    await run('run-b', 'b.ts');
    await run('run-c', 'a.ts');

    expect(raised).toHaveLength(3);
    expect(raised[0]?.operations[0]).not.toBe(raised[1]?.operations[0]);
    expect(raised[2]?.operations[0]).toBe(raised[0]?.operations[0]);
  });

  it('denies the stage when an operator denies it, and leaves it blocked when nobody decides', async () => {
    const policy = new PolicyEngine({ allowedActions: ['sandbox_exec'], approvalThreshold: 'write' });
    const denied = executor({
      policy,
      handlers: { scaffold: handler('should not run') },
      approvals: inbox('denied', 'alice').approvals,
    });
    const refused = await denied.executor.execute(request);
    expect(refused.status).toBe('failed');
    expect(refused.stages[0]).toMatchObject({ status: 'denied' });
    expect(refused.stages[0]?.detail).toMatch(/^alice denied the approval this stage needed/);

    const undecided = executor({
      policy,
      handlers: { scaffold: handler('should not run') },
      approvals: inbox('escalated').approvals,
    });
    const waiting = await undecided.executor.execute(request);
    expect(waiting.status).toBe('unresolved');
    expect(waiting.stages[0]?.status).toBe('blocked');
  });

  it('never asks the inbox about a refusal', async () => {
    const { raised, approvals } = inbox('approved');
    const { executor: exec } = executor({
      policy: new PolicyEngine({ allowedActions: [] }),
      handlers: { scaffold: handler('should not run') },
      approvals,
    });
    const result = await exec.execute(request);
    expect(result.stages[0]?.status).toBe('denied');
    expect(raised).toEqual([]);
  });

  it('records a failed handler and halts, when the stage declares itself retry-safe', async () => {
    const { executor: exec, sink } = executor({
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      handlers: {
        scaffold: { retrySafe: true, run: () => Promise.reject(new Error('boom')) },
      },
    });

    const result = await exec.execute({
      ...request,
      stages: [{ key: 'scaffold', action: 'sandbox_exec', resource: 'repo:x', retrySafe: true }],
    });
    expect(result.status).toBe('failed');
    expect(result.stages[0]?.detail).toBe('boom');
    expect(sink.types()).toEqual(['run.started', 'stage.failed', 'run.finished']);
  });

  it('reports an unresolved stage when a failed body is not declared retry-safe', async () => {
    const { executor: exec, sink } = executor({
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      handlers: {
        scaffold: { run: () => Promise.reject(new Error('boom')) },
      },
    });

    const result = await exec.execute(request);

    // The body may have applied an effect before throwing, so neither `succeeded` nor `failed` is a
    // claim the executor is entitled to make.
    expect(result.status).toBe('unresolved');
    expect(result.stages[0]?.status).toBe('unresolved');
    expect(sink.types()).toEqual(['run.started', 'stage.unresolved', 'run.finished']);
  });
});

describe('run executor memory wiring (G1)', () => {
  it('retrieves once after project authorization and durable scope checks pass', async () => {
    const order: string[] = [];
    const memory = {
      retrieve: () => {
        order.push('retrieve');
        return Promise.resolve({ items: [], negativeKnowledge: [], omitted: 0 });
      },
    } as unknown as MemoryGovernor;
    const exec = new RunExecutor({
      tracer: new Tracer(),
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      eventLog: new InMemoryEventSink(),
      effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(),
      handlers: { scaffold: handler('scaffolded') },
      memory,
      resolveProvenance: NO_PROVENANCE,
      authorizeProject: () => { order.push('authorize'); return true; },
      runProductOf: () => { order.push('recorded'); return Promise.resolve('project-a'); },
    });
    const result = await exec.execute({ ...request, productId: 'project-a' });
    expect(result.status).toBe('succeeded');
    expect(order).toEqual(['authorize', 'recorded', 'retrieve']);
  });

  it('does not retrieve knowledge for a run rejected by project authorization or recorded scope', async () => {
    for (const refusal of ['authorization', 'recorded'] as const) {
      let retrievals = 0;
      const memory = {
        retrieve: () => {
          retrievals += 1;
          return Promise.resolve({ items: [], negativeKnowledge: [], omitted: 0 });
        },
      } as unknown as MemoryGovernor;
      const sink = new InMemoryEventSink();
      const exec = new RunExecutor({
        tracer: new Tracer(),
        policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
        eventLog: sink,
        effects: new InMemoryEffectLedger(),
        runs: new InMemoryRunStore(),
        handlers: { scaffold: handler('scaffolded') },
        memory,
        resolveProvenance: NO_PROVENANCE,
        ...(refusal === 'authorization'
          ? { authorizeProject: () => false }
          : { runProductOf: () => Promise.resolve('different-project') }),
      });
      const result = await exec.execute({ ...request, productId: 'private-project' });
      expect(result.status).toBe('failed');
      expect(retrievals).toBe(0);
      expect(sink.types()).not.toContain('memory.retrieved');
    }
  });

  function memoryExecutor(memory: MemoryGovernor): {
    executor: RunExecutor;
    sink: InMemoryEventSink;
  } {
    const sink = new InMemoryEventSink();
    return {
      sink,
      executor: new RunExecutor({
        tracer: new Tracer(),
        policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
        eventLog: sink,
        effects: new InMemoryEffectLedger(),
        runs: new InMemoryRunStore(),
        handlers: { scaffold: handler('scaffolded') },
        memory,
        resolveProvenance: NO_PROVENANCE,
      }),
    };
  }

  it('retrieves once per run and records it in the event log', async () => {
    const { executor: exec, sink } = memoryExecutor(
      new MemoryGovernor({ store: new InMemoryKnowledgeStore() }),
    );

    const result = await exec.execute(request);
    expect(result.status).toBe('succeeded');
    expect(sink.types()).toEqual([
      'run.started',
      'memory.retrieved',
      'stage.succeeded',
      'run.finished',
    ]);
  });

  it('continues the run when retrieval fails (advisory)', async () => {
    const broken = {
      retrieve: () => Promise.reject(new Error('memory down')),
    } as unknown as MemoryGovernor;
    const { executor: exec, sink } = memoryExecutor(broken);

    const result = await exec.execute(request);
    expect(result.status).toBe('succeeded');
    expect(sink.types()).toEqual([
      'run.started',
      'memory.retrieval_failed',
      'stage.succeeded',
      'run.finished',
    ]);
  });

  it('defers to the orchestrator: no executor-level retrieval when a mesh is wired (F2)', async () => {
    const orchestrator: MeshOrchestrator = {
      // The executor reads a mesh stage's authority from this declaration, so the fixture states it.
      requiredAuthorization: () => ({ action: 'sandbox_exec', resource: 'repo:x' }),
      runStage: () =>
        Promise.resolve({
          producerId: 'agent:backend',
          reviewerId: 'agent:critic',
          score: 0.9,
          accepted: true,
        }),
    };
    const sink = new InMemoryEventSink();
    const exec = new RunExecutor({
      tracer: new Tracer(),
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      eventLog: sink,
      effects: new InMemoryEffectLedger(),
      runs: new InMemoryRunStore(),
      handlers: { scaffold: handler('not used: the mesh handles this stage') },
      memory: new MemoryGovernor({ store: new InMemoryKnowledgeStore() }),
      orchestrator,
      resolveProvenance: NO_PROVENANCE,
    });

    const result = await exec.execute({
      ...request,
      stages: [
        {
          key: 'scaffold',
          action: 'sandbox_exec',
          resource: 'repo:x',
          capability: 'implement-api',
          skillId: 'build-api',
        },
      ],
    });

    expect(result.status).toBe('succeeded');
    expect(sink.types()).toEqual(['run.started', 'stage.succeeded', 'run.finished']);
  });
});

/**
 * A stage body may declare its outcome instead of letting `retrySafe` infer it. The inference cannot
 * tell a confirmed failure from an unknown one, and an external-effect subsystem (deployment) has to:
 * a provider that answered "no" failed, a provider that never answered left the effect unknown.
 */
describe('declared stage outcomes', () => {
  function declaredExecutor(handlerForStage: StageHandler) {
    const sink = new InMemoryEventSink();
    const effects = new InMemoryEffectLedger();
    return {
      sink,
      effects,
      executor: new RunExecutor({
        tracer: new Tracer(),
        policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
        eventLog: sink,
        effects,
        runs: new InMemoryRunStore(),
        handlers: { scaffold: handlerForStage },
        resolveProvenance: NO_PROVENANCE,
      }),
    };
  }

  /** A non-live-system action, so the subject here is the outcome channel and not authorization. */
  function stage(retrySafe: boolean): RunRequest {
    return {
      runId: 'run-declared',
      actor: 'agent:backend',
      kind: 'release',
      stages: [{ key: 'scaffold', action: 'sandbox_exec', resource: 'repo:x', retrySafe }],
    };
  }

  it('reports a declared failure and releases its claim while preserving the terminal verdict', async () => {
    let runs = 0;
    const { executor: exec, sink, effects } = declaredExecutor({
      retrySafe: true,
      run: () => {
        runs += 1;
        return Promise.reject(new StageOutcome('failed', 'the provider refused the release'));
      },
    });

    const result = await exec.execute(stage(true));

    expect(result.status).toBe('failed');
    expect(result.stages[0]?.status).toBe('failed');
    expect(result.stages[0]?.detail).toBe('the provider refused the release');
    expect(sink.types()).toContain('stage.failed');

    // The claim is released, but a terminal run cannot be restarted implicitly.
    expect(await effects.claim({ runId: 'run-declared', stageKey: 'scaffold', effectKey: 'scaffold' }, 'sandbox_exec', 'fixture-owner')).toBe('claimed');
    await expect(exec.execute(stage(true))).rejects.toThrow(/cannot start/i);
    expect(runs).toBe(1);
  });

  it('reports a declared unknown as unresolved, not failed, and keeps the claim', async () => {
    let runs = 0;
    const { executor: exec, sink, effects } = declaredExecutor({
      run: () => {
        runs += 1;
        return Promise.reject(new StageOutcome('unresolved', 'the provider never answered'));
      },
    });

    const result = await exec.execute(stage(true));

    expect(result.status).toBe('unresolved');
    expect(result.stages[0]?.status).toBe('unresolved');
    expect(result.stages[0]?.detail).toBe('the provider never answered');
    expect(sink.types()).toContain('stage.unresolved');

    // The claim is intact, so a redelivery does not silently re-attempt what may already have happened.
    expect(await effects.claim({ runId: 'run-declared', stageKey: 'scaffold', effectKey: 'scaffold' }, 'sandbox_exec', 'fixture-owner')).toBe('stalled');
    await expect(exec.execute(stage(true))).rejects.toThrow(/cannot start/i);
    expect(runs).toBe(1);
  });

  it('leaves inference untouched when a body declares nothing', async () => {
    const { executor: exec } = declaredExecutor({
      run: () => Promise.reject(new Error('plain boom')),
    });

    // No declaration and no retrySafe: the pre-existing rule and its message, unchanged.
    const result = await exec.execute(stage(false));
    expect(result.stages[0]?.status).toBe('unresolved');
    expect(result.stages[0]?.detail).toBe(
      'body failed and retry safety was not established: plain boom',
    );
  });

  it('keeps the claim when a trusted safe handler is not requested as retry-safe', async () => {
    const { executor: exec, effects } = declaredExecutor({
      retrySafe: true,
      run: () => Promise.reject(new Error('uncertain')),
    });
    const result = await exec.execute(stage(false));
    expect(result.stages[0]?.status).toBe('unresolved');
    expect(await effects.claim(
      { runId: 'run-declared', stageKey: 'scaffold', effectKey: 'scaffold' },
      'sandbox_exec',
      'fixture-owner',
    )).toBe('stalled');
  });
});

/** Captures the trace the executor created, so a test can inspect the spans after a throw. */
class CapturingTracer extends Tracer {
  trace?: Trace;
  override startTrace(runId: string): Trace {
    const trace = super.startTrace(runId);
    this.trace = trace;
    return trace;
  }
}

/**
 * A rejection after a successful start from executor infrastructure (`policy.authorize`,
 * `effects.claim`, a pre-termination `eventLog.append`) is not a stage failure and must not leave the
 * run stranded `running` with an open span — the run would look forever in flight (F2/R55).
 */
describe('executor infrastructure failures', () => {
  it.each(['cancel-read', 'start'] as const)('does not close a run when %s fails before start', async (failure) => {
    const finishes: string[] = [];
    const runs: RunStore = {
      cancelRequested: () => failure === 'cancel-read' ? Promise.reject(new Error('read failed')) : Promise.resolve(false),
      start: () => Promise.reject(new Error('start failed')),
      finish: (_runId, status) => { finishes.push(status); return Promise.resolve(); },
    };
    const exec = new RunExecutor({ tracer: new Tracer(), runs, eventLog: new InMemoryEventSink(),
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }), effects: new InMemoryEffectLedger(),
      handlers: { scaffold: handler('never reached') }, resolveProvenance: NO_PROVENANCE });
    await expect(exec.execute(request)).rejects.toThrow(failure === 'cancel-read' ? 'read failed' : 'start failed');
    expect(finishes).toEqual([]);
  });

  it('records an unresolved verdict and ends the root span when effects.claim throws', async () => {
    const runs = new InMemoryRunStore();
    const tracer = new CapturingTracer();
    const ledger: EffectLedger = {
      claim: () => Promise.reject(new Error('ledger down')),
      complete: () => Promise.resolve(),
      release: () => Promise.resolve(),
    };
    const exec = new RunExecutor({
      tracer,
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      eventLog: new InMemoryEventSink(),
      effects: ledger,
      runs,
      handlers: { scaffold: handler('never reached') },
      resolveProvenance: NO_PROVENANCE,
    });

    await expect(exec.execute(request)).rejects.toThrow('ledger down');

    // Fail closed: not `running` (a stranded run) — the executor recorded an `unresolved` verdict.
    expect(runs.runs.get('run-1')?.status).toBe('unresolved');
    expect(runs.runs.get('run-1')?.reason).toBe('ledger down');
    // The root span was ended on the throw path, so nothing is left open.
    const rootSpan = tracer.trace?.spans().find((record) => record.name === 'workflow');
    expect(rootSpan?.end).not.toBeNull();
    expect(rootSpan?.durationMs).not.toBeNull();
  });

  it('leaves the run open when a redelivery will follow, so the retry records the verdict', async () => {
    const runs = new InMemoryRunStore();
    let failClaim = true;
    const ledger: EffectLedger = {
      claim: () =>
        failClaim ? Promise.reject(new Error('ledger blip')) : Promise.resolve('claimed' as const),
      complete: () => Promise.resolve(),
      release: () => Promise.resolve(),
    };
    const exec = new RunExecutor({
      tracer: new CapturingTracer(),
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      eventLog: new InMemoryEventSink(),
      effects: ledger,
      runs,
      handlers: { scaffold: handler('scaffolded') },
      resolveProvenance: NO_PROVENANCE,
    });

    await expect(exec.execute(request, { attempt: 0, finalAttempt: false })).rejects.toThrow(
      'ledger blip',
    );
    expect(runs.runs.get('run-1')?.status).not.toBe('unresolved');

    failClaim = false;
    await exec.execute(request, { attempt: 1, finalAttempt: true });
    expect(runs.runs.get('run-1')?.status).toBe('succeeded');
  });
});

/**
 * Project identity is bounded: the ids stay caller-supplied, so what the executor can check is that
 * the stage, the request and the durable record agree with each other. Every case here is about a
 * disagreement being refused *before* the handler and its effects, which is the property that matters.
 */
describe('project scope before effects', () => {
  const scopedHandler = (detail: string): StageHandler & { calls: number } => {
    const tracked = {
      calls: 0,
      requiredProjectParam: 'projectId',
      run: () => {
        tracked.calls += 1;
        return Promise.resolve({ detail });
      },
    };
    return tracked;
  };

  const scopedRequest = (productId: string | undefined, params: Record<string, unknown>): RunRequest => ({
    runId: 'run-scope',
    actor: 'operator',
    kind: 'build',
    ...(productId === undefined ? {} : { productId }),
    stages: [{ key: 'scoped', action: 'read', resource: 'repo:x', params }],
  });

  function scopeExecutor(
    stage: StageHandler,
    options: {
      recorded?: string | null;
      authorizeProject?: (input: {
        actor: string;
        productId: string | undefined;
      }) => boolean | Promise<boolean>;
    } = {},
  ): { executor: RunExecutor; sink: InMemoryEventSink; runs: InMemoryRunStore } {
    const sink = new InMemoryEventSink();
    const runs = new InMemoryRunStore();
    return {
      sink,
      runs,
      executor: new RunExecutor({
        tracer: new Tracer(),
        // `read` is allowed, so a refusal below can only be the project check.
        policy: new PolicyEngine({ allowedActions: ['read'] }),
        eventLog: sink,
        effects: new InMemoryEffectLedger(),
        runs,
        handlers: { scoped: stage },
        resolveProvenance: NO_PROVENANCE,
        ...(options.recorded === undefined
          ? {}
          : { runProductOf: () => Promise.resolve(options.recorded ?? null) }),
        ...(options.authorizeProject === undefined
          ? {}
          : { authorizeProject: options.authorizeProject }),
      }),
    };
  }

  it('denies a stage whose supplied project differs from the run product, before the handler runs', async () => {
    const stage = scopedHandler('ran');
    const { executor: exec, sink } = scopeExecutor(stage);

    const result = await exec.execute(scopedRequest('product-a', { projectId: 'product-b' }));

    expect(result.stages[0]?.status).toBe('denied');
    expect(result.stages[0]?.detail).toMatch(/product-a.*product-b|product-b.*product-a/);
    expect(stage.calls).toBe(0);
    expect(sink.types()).toContain('stage.denied');
    expect(sink.types()).not.toContain('stage.succeeded');
  });

  it('runs the stage when the supplied project matches the run product', async () => {
    const stage = scopedHandler('ran');
    const { executor: exec } = scopeExecutor(stage);

    const result = await exec.execute(scopedRequest('product-a', { projectId: 'product-a' }));

    expect(result.stages[0]?.status).toBe('succeeded');
    expect(stage.calls).toBe(1);
  });

  it('leaves an unscoped run to establish its project from the stage, as before', async () => {
    const stage = scopedHandler('ran');
    const { executor: exec } = scopeExecutor(stage);

    const result = await exec.execute(scopedRequest(undefined, { projectId: 'product-b' }));

    expect(result.stages[0]?.status).toBe('succeeded');
    expect(stage.calls).toBe(1);
  });

  it('refuses the run when the queued request names another product than the record', async () => {
    const stage = scopedHandler('ran');
    const { executor: exec, sink, runs } = scopeExecutor(stage, { recorded: 'product-a' });

    const result = await exec.execute(scopedRequest('product-b', {}));

    expect(result.status).toBe('failed');
    expect(result.stages).toEqual([]);
    expect(stage.calls).toBe(0);
    expect(runs.runs.get('run-scope')?.status).toBe('failed');
    expect(sink.types()).toContain('run.scope_mismatch');
    expect(sink.types()).not.toContain('run.finished');
    expect(sink.types()).not.toContain('stage.succeeded');
  });

  it('refuses a request that claims a product the record does not hold', async () => {
    const stage = scopedHandler('ran');
    const { executor: exec } = scopeExecutor(stage, { recorded: null });

    const result = await exec.execute(scopedRequest('product-b', {}));

    expect(result.status).toBe('failed');
    expect(stage.calls).toBe(0);
  });

  it('runs when the request and the record hold the same product', async () => {
    const stage = scopedHandler('ran');
    const { executor: exec, sink } = scopeExecutor(stage, { recorded: 'product-a' });

    const result = await exec.execute(scopedRequest('product-a', { projectId: 'product-a' }));

    expect(result.status).toBe('succeeded');
    expect(stage.calls).toBe(1);
    expect(sink.types()).not.toContain('run.scope_mismatch');
  });

  it('refuses an unowned product before the handler, with its own event', async () => {
    const stage = scopedHandler('ran');
    const { executor: exec, sink, runs } = scopeExecutor(stage, {
      authorizeProject: ({ productId }) => productId === 'product-a',
    });

    const result = await exec.execute(scopedRequest('product-b', { projectId: 'product-b' }));

    expect(result.status).toBe('failed');
    expect(result.stages).toEqual([]);
    expect(stage.calls).toBe(0);
    expect(runs.runs.get('run-scope')?.status).toBe('failed');
    expect(sink.types()).toContain('run.scope_forbidden');
    expect(sink.types()).not.toContain('stage.succeeded');
  });

  it('refuses an unscoped run when ownership is configured', async () => {
    const stage = scopedHandler('ran');
    const { executor: exec, sink } = scopeExecutor(stage, {
      authorizeProject: ({ productId }) => productId !== undefined,
    });

    const result = await exec.execute(scopedRequest(undefined, {}));

    expect(result.status).toBe('failed');
    expect(stage.calls).toBe(0);
    expect(sink.types()).toContain('run.scope_forbidden');
  });

  it('fails closed when the ownership authorizer throws', async () => {
    const stage = scopedHandler('ran');
    const { executor: exec, sink } = scopeExecutor(stage, {
      authorizeProject: () => {
        throw new Error('ownership store unavailable');
      },
    });

    const result = await exec.execute(scopedRequest('product-a', { projectId: 'product-a' }));

    expect(result.status).toBe('failed');
    expect(stage.calls).toBe(0);
    expect(sink.types()).toContain('run.scope_forbidden');
  });

  it('runs an owned product through the handler', async () => {
    const stage = scopedHandler('ran');
    const { executor: exec, sink } = scopeExecutor(stage, {
      recorded: 'product-a',
      authorizeProject: ({ productId }) => productId === 'product-a',
    });

    const result = await exec.execute(scopedRequest('product-a', { projectId: 'product-a' }));

    expect(result.status).toBe('succeeded');
    expect(stage.calls).toBe(1);
    expect(sink.types()).not.toContain('run.scope_forbidden');
  });
});

/**
 * A registration whose operation depends on its params cannot declare one static resource honestly.
 * These cases pin the rule the resolver is held to: it is resolved once, from the same context the body
 * would receive, **before** policy, approval, the effect claim and the body — and `undefined` is a
 * refusal, not a pass. A forged label therefore never reaches the handler, whatever the request says.
 */
describe('a handler binding resolved from the stage context', () => {
  /** The release request the deployment handler serves: its target is in the params, not in the label. */
  const releaseStage = (overrides: Partial<StageSpec> = {}): StageSpec => ({
    key: 'deploy',
    action: 'request_deploy',
    resource: 'deployment:proj-1:staging',
    params: { projectId: 'proj-1', environment: 'staging' },
    ...overrides,
  });

  const releaseRequest = (stage: StageSpec): RunRequest => ({
    runId: 'run-binding',
    actor: 'agent:devops',
    kind: 'release',
    stages: [stage],
  });

  /** What a resolver over the params derives: the exact operation, or nothing it can establish. */
  const resolvedBinding = (context: StageContext): StageBinding | undefined => {
    const projectId = context.params.projectId;
    const environment = context.params.environment;
    return typeof projectId === 'string' && typeof environment === 'string'
      ? { action: 'request_deploy', resource: `deployment:${projectId}:${environment}` }
      : undefined;
  };

  interface Counted extends StageHandler {
    calls: number;
    seen: StageContext[];
  }

  function counted(binding: StageHandler['requiredAuthorization']): Counted {
    const stage: Counted = {
      calls: 0,
      seen: [],
      run: (context) => {
        stage.calls += 1;
        stage.seen.push(context);
        return Promise.resolve({ detail: 'shipped' });
      },
    };
    if (binding !== undefined) {
      stage.requiredAuthorization = binding;
    }
    return stage;
  }

  function wiring(
    stage: StageHandler,
    options: { hold?: boolean; approvals?: ApprovalHandoff } = {},
  ) {
    const sink = new InMemoryEventSink();
    const effects = new InMemoryEffectLedger();
    const decisions: string[] = [];
    const result: 'require_approval' | 'allow' =
      options.hold === true ? 'require_approval' : 'allow';
    const executor = new RunExecutor({
      tracer: new Tracer(),
      policy: {
        authorize: (input) => {
          decisions.push(`${input.action} ${input.resource}`);
          return { result, reason: 'fixture', at: 'now' };
        },
      },
      eventLog: sink,
      effects,
      runs: new InMemoryRunStore(),
      handlers: { deploy: stage },
      resolveProvenance: NO_PROVENANCE,
      ...(options.approvals === undefined ? {} : { approvals: options.approvals }),
    });
    return { executor, effects, decisions, sink };
  }

  /** True when nothing holds this effect: the stage never reached the claim. */
  const unclaimed = async (effects: InMemoryEffectLedger): Promise<boolean> =>
    (await effects.claim(
      { runId: 'run-binding', stageKey: 'deploy', effectKey: 'deploy' },
      'request_deploy',
      'observer',
    )) === 'claimed';

  it('runs a stage that requests exactly the static binding', async () => {
    const stage = counted({ action: 'request_deploy', resource: 'deployment:proj-1:staging' });
    const { executor: exec, decisions } = wiring(stage);

    const result = await exec.execute(releaseRequest(releaseStage()));

    expect(result.stages[0]?.status).toBe('succeeded');
    expect(stage.calls).toBe(1);
    expect(decisions).toEqual(['request_deploy deployment:proj-1:staging']);
  });

  it('denies a stage whose label differs from the static binding, before policy and the body', async () => {
    const stage = counted({ action: 'request_deploy', resource: 'deployment:proj-1:staging' });
    const { executor: exec, decisions } = wiring(stage);

    const result = await exec.execute(releaseRequest(releaseStage({ action: 'read' })));

    expect(result.stages[0]?.status).toBe('denied');
    expect(result.stages[0]?.detail).toContain(
      'must request request_deploy on deployment:proj-1:staging',
    );
    expect(stage.calls).toBe(0);
    expect(decisions).toEqual([]);
  });

  it('resolves the binding from the stage context, and runs the stage that matches it', async () => {
    const stage = counted(resolvedBinding);
    const { executor: exec, decisions } = wiring(stage);

    const result = await exec.execute(releaseRequest(releaseStage()));

    expect(result.stages[0]?.status).toBe('succeeded');
    expect(stage.calls).toBe(1);
    expect(stage.seen[0]?.params).toEqual({ projectId: 'proj-1', environment: 'staging' });
    expect(decisions).toEqual(['request_deploy deployment:proj-1:staging']);
  });

  it('denies a forged label before policy, approval, the claim and the body', async () => {
    const stage = counted(resolvedBinding);
    const inboxes = inbox('approved');
    // The policy would hold the *labelled* operation for a human, so a refusal that arrived any later
    // would show up as a raised approval or a taken claim rather than as a denial.
    const { executor: exec, effects, decisions, sink } = wiring(stage, {
      hold: true,
      approvals: inboxes.approvals,
    });

    const result = await exec.execute(
      // The params name staging in a project this run may deploy to; the label names production in
      // another project — the label is the caller's, and the resolver ignores it.
      releaseRequest(releaseStage({ resource: 'deployment:other:production' })),
    );

    expect(result.stages[0]?.status).toBe('denied');
    expect(result.stages[0]?.detail).toContain(
      'must request request_deploy on deployment:proj-1:staging',
    );
    expect(stage.calls).toBe(0);
    expect(decisions).toEqual([]);
    expect(inboxes.raised).toEqual([]);
    expect(await unclaimed(effects)).toBe(true);
    expect(sink.types()).toEqual(['run.started', 'stage.denied', 'run.finished']);
  });

  it('refuses the stage when the resolver cannot establish the operation', async () => {
    const stage = counted(resolvedBinding);
    const { executor: exec, effects, decisions } = wiring(stage);

    const result = await exec.execute(
      // No `environment`: the resolver cannot say what would be deployed, and undefined is a refusal
      // rather than an invitation to fall back to the label.
      releaseRequest(releaseStage({ params: { projectId: 'proj-1' } })),
    );

    expect(result.stages[0]?.status).toBe('denied');
    expect(result.stages[0]?.detail).toContain('no stage parameter establishes');
    expect(stage.calls).toBe(0);
    expect(decisions).toEqual([]);
    expect(await unclaimed(effects)).toBe(true);
  });

  it('refuses the stage when the resolver throws, instead of running it on the label', async () => {
    const stage = counted(() => {
      throw new Error('the target could not be read');
    });
    const { executor: exec, decisions } = wiring(stage);

    const result = await exec.execute(releaseRequest(releaseStage()));

    expect(result.stages[0]?.status).toBe('denied');
    expect(result.stages[0]?.detail).toContain('could not establish the operation');
    expect(result.stages[0]?.detail).toContain('the target could not be read');
    expect(stage.calls).toBe(0);
    expect(decisions).toEqual([]);
  });
});

/**
 * Cancellation is a request about intent. These cases pin what makes it safe rather than merely
 * present: a stage already running is never interrupted, its claim is never released, cancelled or
 * re-owned to produce the verdict, and `canceled` is written only where the attempt can attest that it
 * stopped. Two stages under one allowed policy, so every difference below is the cancellation.
 */
describe('cancellation stops the run at a boundary, never inside a stage', () => {
  function stagedRun(): {
    request: RunRequest;
    calls: string[];
    handlers: Record<string, StageHandler>;
  } {
    const calls: string[] = [];
    const stage = (key: string): StageHandler => ({
      run: () => {
        calls.push(key);
        return Promise.resolve({ detail: `${key} done` });
      },
    });
    return {
      calls,
      handlers: { first: stage('first'), second: stage('second') },
      request: {
        runId: 'run-cancel',
        actor: 'operator',
        kind: 'build',
        stages: [
          { key: 'first', action: 'sandbox_exec', resource: 'repo:x' },
          { key: 'second', action: 'sandbox_exec', resource: 'repo:x' },
        ],
      },
    };
  }

  /**
   * A run store whose cancellation intent appears from the `nth` read of it onward. The executor asks
   * once per boundary — before the run starts, before each stage is claimed, and once after a stage
   * settles — so counting the reads exercises exactly one boundary at a time.
   */
  function intentOnRead(nth: number): { runs: RunStore; reads: () => number } {
    const records = new InMemoryRunStore();
    let reads = 0;
    return {
      reads: () => reads,
      runs: {
        start: (runId, attempt) => records.start(runId, attempt),
        finish: (runId, status, reason) => records.finish(runId, status, reason),
        cancelRequested: () => {
          reads += 1;
          return Promise.resolve(reads >= nth);
        },
      },
    };
  }

  function executorFor(
    runs: RunStore,
    handlers: Record<string, StageHandler>,
    effects: EffectLedger = new InMemoryEffectLedger(),
  ): { executor: RunExecutor; sink: InMemoryEventSink } {
    const sink = new InMemoryEventSink();
    return {
      sink,
      executor: new RunExecutor({
        tracer: new Tracer(),
        policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
        eventLog: sink,
        effects,
        runs,
        handlers,
        resolveProvenance: NO_PROVENANCE,
      }),
    };
  }

  it('records a queued run canceled, with no stage and no claim, when the intent arrived first', async () => {
    const { request, calls, handlers } = stagedRun();
    const records = new InMemoryRunStore();
    // A producer wrote the intent as `pending`; an operator canceled before any worker picked it up.
    records.runs.set(request.runId, {
      status: 'pending',
      cancelRequestedAt: '2026-11-01T10:00:00.000Z',
      cancelRequestedBy: 'operator',
      cancelReason: 'no longer needed',
    });
    const effects = new InMemoryEffectLedger();
    const { executor: exec, sink } = executorFor(records, handlers, effects);

    const result = await exec.execute(request);

    expect(result.status).toBe('canceled');
    expect(result.stages).toEqual([]);
    expect(calls).toEqual([]);
    expect(records.runs.get(request.runId)?.status).toBe('canceled');
    // One terminal event, of its own type: the run stopped, and no stage ever started.
    expect(sink.types()).toEqual(['run.canceled']);
    // Nothing was claimed, so a later delivery of this run has nothing to be blocked by.
    expect(await effects.claim({ runId: request.runId, stageKey: 'first', effectKey: 'first' }, 'write', 'later'))
      .toBe('claimed');
  });

  it('takes no claim and runs no handler when the intent is set before the first claim', async () => {
    const { request, calls, handlers } = stagedRun();
    const { runs, reads } = intentOnRead(2);
    const effects = new InMemoryEffectLedger();
    const { executor: exec, sink } = executorFor(runs, handlers, effects);

    const result = await exec.execute(request);

    expect(result.status).toBe('canceled');
    expect(calls).toEqual([]);
    expect(result.stages).toEqual([]);
    expect(reads()).toBe(2);
    expect(sink.types()).toEqual(['run.started', 'run.canceled']);
    expect(await effects.claim({ runId: request.runId, stageKey: 'first', effectKey: 'first' }, 'write', 'later'))
      .toBe('claimed');
  });

  it('lets the running stage settle, then records canceled — no further stage, no claim touched', async () => {
    const { request, calls, handlers } = stagedRun();
    // The intent becomes visible on the read taken after the first stage settles: exactly the case a
    // stage that is already running produces.
    const { runs, reads } = intentOnRead(3);
    const effects = new InMemoryEffectLedger();
    const { executor: exec, sink } = executorFor(runs, handlers, effects);

    const result = await exec.execute(request);

    expect(calls).toEqual(['first']);
    expect(result.status).toBe('canceled');
    // The stage that ran is recorded as it actually settled, not rewritten by the cancellation.
    expect(result.stages).toMatchObject([
      { key: 'first', action: 'sandbox_exec', status: 'succeeded', detail: 'first done' },
    ]);
    expect(result.stages[0]?.decision).toBeDefined();
    expect(result.stages[1]).toBeUndefined();
    expect(reads()).toBe(3);
    expect(sink.types()).toEqual(['run.started', 'stage.succeeded', 'run.canceled']);
    // The claim of the settled stage is completed, not released: an applied effect keeps its record.
    expect(await effects.claim({ runId: request.runId, stageKey: 'first', effectKey: 'first' }, 'write', 'later'))
      .toBe('already-applied');
    // The stage that never ran was never claimed.
    expect(await effects.claim({ runId: request.runId, stageKey: 'second', effectKey: 'second' }, 'write', 'later'))
      .toBe('claimed');
  });

  it('does not report success for a run canceled while its only stage ran', async () => {
    const records = new InMemoryRunStore();
    const effects = new InMemoryEffectLedger();
    const request: RunRequest = {
      runId: 'run-last',
      actor: 'operator',
      kind: 'build',
      stages: [{ key: 'only', action: 'sandbox_exec', resource: 'repo:x' }],
    };
    const { executor: exec, sink } = executorFor(
      records,
      {
        only: {
          run: async () => {
            await records.requestCancel(request.runId, { actor: 'operator', reason: 'stop' });
            return { detail: 'wrote everything' };
          },
        },
      },
      effects,
    );

    const result = await exec.execute(request);

    // The stage did succeed — and the run still reads canceled, because the operator asked it to stop
    // and the attempt stopped. With no later stage to block, the settled-stage check is the only
    // boundary that can record that.
    expect(result.stages.map((stage) => stage.status)).toEqual(['succeeded']);
    expect(result.status).toBe('canceled');
    expect(sink.types()).toEqual(['run.started', 'stage.succeeded', 'run.canceled']);
    // The applied effect keeps its record: the verdict is about intent, not about undoing work.
    expect(
      await effects.claim({ runId: request.runId, stageKey: 'only', effectKey: 'only' }, 'retry', 'later'),
    ).toBe('already-applied');
    expect(records.runs.get(request.runId)?.status).toBe('canceled');
  });

  it('leaves an unresolved stage unresolved, and its claim held, when a cancel is asked for mid-stage', async () => {
    const { request, calls, handlers } = stagedRun();
    const records = new InMemoryRunStore();
    const effects = new InMemoryEffectLedger();
    const { executor: exec, sink } = executorFor(
      records,
      {
        ...handlers,
        first: {
          run: async () => {
            calls.push('first');
            // The operator asks while this stage runs. It keeps running to its own verdict.
            await records.requestCancel(request.runId, { actor: 'operator', reason: 'stop please' });
            throw new Error('the provider never answered');
          },
        },
      },
      effects,
    );

    const result = await exec.execute(request);

    // Unresolved, not canceled: whether that stage applied an effect is unknown, and a cancellation is
    // not evidence about effects. The verdict therefore stays open for a human, as it does uncancelled.
    expect(result.status).toBe('unresolved');
    expect(result.stages[0]?.status).toBe('unresolved');
    expect(calls).toEqual(['first']);
    expect(sink.types()).toEqual(['run.started', 'stage.unresolved', 'run.finished']);
    // The claim is retained — cancellation never releases it — and the intent is still on the record.
    expect(await effects.claim({ runId: request.runId, stageKey: 'first', effectKey: 'first' }, 'write', 'later'))
      .toBe('stalled');
    expect(records.runs.get(request.runId)?.cancelRequestedAt).toBeDefined();
    expect(records.runs.get(request.runId)?.status).toBe('unresolved');
  });

  it('records a failed stage as canceled once it settled and the intent was set', async () => {
    const { request, calls, handlers } = stagedRun();
    const records = new InMemoryRunStore();
    const effects = new InMemoryEffectLedger();
    const { executor: exec, sink } = executorFor(
      records,
      {
        ...handlers,
        first: {
          run: async () => {
            calls.push('first');
            await records.requestCancel(request.runId, { actor: 'operator', reason: 'stop please' });
            throw new StageOutcome('failed', 'the target refused the write');
          },
        },
      },
      effects,
    );

    const result = await exec.execute(request);

    expect(result.status).toBe('canceled');
    // The stage's own verdict is kept, and the run's reason names the failure the cancellation stopped on.
    expect(result.stages[0]?.status).toBe('failed');
    expect(sink.types()).toEqual(['run.started', 'stage.failed', 'run.canceled']);
    expect(result.runId).toBe(request.runId);
    // A handler that did not declare itself retry-safe keeps its claim, cancelled or not.
    expect(await effects.claim({ runId: request.runId, stageKey: 'first', effectKey: 'first' }, 'write', 'later'))
      .toBe('stalled');
    expect(calls).toEqual(['first']);
  });
});

/**
 * The in-flight half of the cancellation path: the executor's own cancellation source, the signal it
 * gives a stage body, and the verdicts an abort produces. Every test here would hang (and fail on its
 * own timeout) without the source that aborts the call, which is what makes them non-vacuous.
 */
describe('a cancellation aborts the call that is running, without touching its claim', () => {
  /** A body that never settles until its stage's abort fires, reporting the abort as its error. */
  function abortedBody(record: {
    startedAt?: number;
    abortedAt?: number;
    error?: unknown;
  }): StageHandler {
    return {
      run: (context) =>
        new Promise<{ detail: string }>((_resolve, reject) => {
          record.startedAt = Date.now();
          const signal = context.signal;
          const fail = (): void => {
            record.abortedAt = Date.now();
            const reason: Error =
              signal?.reason instanceof Error
                ? signal.reason
                : Object.assign(new Error('the call was aborted'), { name: 'AbortError' });
            record.error = reason;
            reject(reason);
          };
          if (signal === undefined) {
            return;
          }
          if (signal.aborted) {
            fail();
            return;
          }
          signal.addEventListener('abort', fail, { once: true });
        }),
    };
  }

  function inFlightRun(runId: string): RunRequest {
    return {
      runId,
      actor: 'operator',
      kind: 'build',
      stages: [
        { key: 'first', action: 'sandbox_exec', resource: 'repo:x' },
        { key: 'second', action: 'sandbox_exec', resource: 'repo:x' },
      ],
    };
  }

  it('does not mark an interrupted body successful when it resolves after abort', async () => {
    const request = inFlightRun('run-abort-ignored');
    const records = new InMemoryRunStore();
    const effects = new InMemoryEffectLedger();
    const sink = new InMemoryEventSink();
    const exec = new RunExecutor({
      tracer: new Tracer(), policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      eventLog: sink, effects, runs: records, resolveProvenance: NO_PROVENANCE,
      handlers: { first: { run: (context) => new Promise((resolve) => {
        context.signal?.addEventListener('abort', () => resolve({ detail: 'late success' }), { once: true });
      }) }, second: { run: () => Promise.resolve({ detail: 'never' }) } },
    });
    const cancel = setTimeout(() => {
      void records.requestCancel(request.runId, { actor: 'operator' }).catch(() => undefined);
    }, 20);
    const result = await exec.execute(request);
    clearTimeout(cancel);
    expect(result.status).toBe('unresolved');
    expect(result.stages.map((entry) => entry.status)).toEqual(['unresolved']);
    expect(sink.types()).not.toContain('stage.succeeded');
    expect(await effects.claim({ runId: request.runId, stageKey: 'first', effectKey: 'first' }, 'write', 'later'))
      .toBe('stalled');
  }, 10_000);

  it('stops waiting for an uncooperative body after cancellation and a cleanup grace period', async () => {
    vi.useFakeTimers();
    const request = inFlightRun('run-abort-stuck');
    const records = new InMemoryRunStore();
    const effects = new InMemoryEffectLedger();
    const sink = new InMemoryEventSink();
    let entered = false;
    let finish: ((value: { detail: string }) => void) | undefined;
    const exec = new RunExecutor({
      tracer: new Tracer(), policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      eventLog: sink, effects, runs: records, resolveProvenance: NO_PROVENANCE,
      handlers: { first: { run: () => new Promise((resolve) => { entered = true; finish = resolve; }) },
        second: { run: () => Promise.resolve({ detail: 'never' }) } },
    });
    const execution = exec.execute(request);
    let result: Awaited<typeof execution> | undefined;
    void execution.then((value) => { result = value; });
    try {
      for (let i = 0; i < 100 && !entered; i += 1) await Promise.resolve();
      expect(entered).toBe(true);
      await records.requestCancel(request.runId, { actor: 'operator' });
      await vi.advanceTimersByTimeAsync(21_000);
      expect(result?.status).toBe('unresolved');
      expect(result?.stages[0]?.status).toBe('unresolved');
      expect(sink.types()).not.toContain('stage.succeeded');
      expect(await effects.claim({ runId: request.runId, stageKey: 'first', effectKey: 'first' }, 'write', 'later'))
        .toBe('stalled');
      finish?.({ detail: 'late fixture completion' });
      await Promise.resolve();
      expect(sink.types()).not.toContain('stage.succeeded');
    } finally {
      finish?.({ detail: 'late fixture completion' });
      await execution;
      vi.useRealTimers();
    }
  });

  it('waits for cooperative cleanup during the abort grace period', async () => {
    vi.useFakeTimers();
    const request = inFlightRun('run-abort-cleanup');
    const records = new InMemoryRunStore();
    let entered = false;
    let cleaned = false;
    const exec = new RunExecutor({
      tracer: new Tracer(), policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      eventLog: new InMemoryEventSink(), effects: new InMemoryEffectLedger(), runs: records,
      resolveProvenance: NO_PROVENANCE,
      handlers: { first: { run: (context) => new Promise((resolve) => {
        entered = true;
        context.signal?.addEventListener('abort', () => {
          setTimeout(() => { cleaned = true; resolve({ detail: 'cleaned' }); }, 1_000);
        }, { once: true });
      }) }, second: { run: () => Promise.resolve({ detail: 'never' }) } },
    });
    try {
      const execution = exec.execute(request);
      let settled = false;
      void execution.then(() => { settled = true; });
      for (let i = 0; i < 100 && !entered; i += 1) await Promise.resolve();
      expect(entered).toBe(true);
      await records.requestCancel(request.runId, { actor: 'operator' });
      await vi.advanceTimersByTimeAsync(750);
      expect(settled).toBe(false);
      expect(cleaned).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      expect((await execution).status).toBe('unresolved');
      expect(cleaned).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('records monitoring loss as unresolved without claiming an operator canceled', async () => {
    vi.useFakeTimers();
    let entered = false;
    class OfflineDuringBody extends InMemoryRunStore {
      override cancelRequested(runId: string): Promise<boolean> {
        return entered ? Promise.reject(new Error('fixture offline')) : super.cancelRequested(runId);
      }
    }
    const request = inFlightRun('monitor-offline');
    const records = new OfflineDuringBody();
    const effects = new InMemoryEffectLedger();
    const sink = new InMemoryEventSink();
    const exec = new RunExecutor({
      tracer: new Tracer(), policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      eventLog: sink, effects, runs: records, resolveProvenance: NO_PROVENANCE,
      handlers: { first: { run: (context) => new Promise((_resolve, reject) => {
        entered = true;
        context.signal?.addEventListener('abort', () => reject(new Error('interrupted')), { once: true });
      }) }, second: { run: () => Promise.resolve({ detail: 'never' }) } },
    });
    try {
      const pending = exec.execute(request);
      for (let i = 0; i < 100 && !entered; i += 1) await Promise.resolve();
      expect(entered).toBe(true);
      await vi.advanceTimersByTimeAsync(5_500);
      const result = await pending;
      expect(result.status).toBe('unresolved');
      expect(result.stages[0]?.detail).toContain('monitoring became unavailable');
      expect(result.stages[0]?.detail).not.toContain('cancellation was requested');
      expect(sink.types()).not.toContain('stage.succeeded');
      expect(await effects.claim({ runId: request.runId, stageKey: 'first', effectKey: 'first' }, 'write', 'later'))
        .toBe('stalled');
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts the body within the poll bound, and the stage stays unresolved with its claim held', async () => {
    const request = inFlightRun('run-inflight');
    const records = new InMemoryRunStore();
    const effects = new InMemoryEffectLedger();
    const sink = new InMemoryEventSink();
    const record: { startedAt?: number; abortedAt?: number; error?: unknown } = {};
    let secondRan = false;
    const exec = new RunExecutor({
      tracer: new Tracer(),
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      eventLog: sink,
      effects,
      runs: records,
      handlers: {
        first: abortedBody(record),
        second: {
          run: () => {
            secondRan = true;
            return Promise.resolve({ detail: 'never' });
          },
        },
      },
      resolveProvenance: NO_PROVENANCE,
    });

    // The operator's intent is committed while the first stage's call is in flight.
    const cancel = setTimeout(() => {
      void records.requestCancel(request.runId, { actor: 'operator', reason: 'stop now' }).catch(() => undefined);
    }, 20);
    const result = await exec.execute(request);
    clearTimeout(cancel);

    const startedAt = record.startedAt ?? 0;
    const abortedAt = record.abortedAt ?? 0;
    expect(startedAt).toBeGreaterThan(0);
    // The bound: the intent is read by the poll, so the abort fires within about one interval of it
    // landing rather than at the end of the call. Four intervals is the generous ceiling for a loaded
    // machine; the interval itself is what the documented bound states.
    expect(abortedAt).toBeGreaterThan(0);
    expect(abortedAt - startedAt).toBeLessThanOrEqual(CANCEL_POLL_INTERVAL_MS * 4);

    // Unresolved, never canceled: the call was interrupted and whether it applied an effect is unknown.
    expect(result.status).toBe('unresolved');
    expect(result.stages.map((stage) => stage.status)).toEqual(['unresolved']);
    expect(result.stages[0]?.detail).toContain("stage 'first'");
    expect(result.stages[0]?.detail).toContain('aborted');
    // No further stage, no further attempt.
    expect(secondRan).toBe(false);
    expect(sink.types()).toEqual(['run.started', 'stage.unresolved', 'run.finished']);
    // The claim is held, not released: an abort is not evidence about the effect.
    expect(
      await effects.claim({ runId: request.runId, stageKey: 'first', effectKey: 'first' }, 'write', 'later'),
    ).toBe('stalled');
    expect(
      await effects.claim({ runId: request.runId, stageKey: 'second', effectKey: 'second' }, 'write', 'later'),
    ).toBe('claimed');
    // The intent remains on the record, and the run is left for a human to close.
    expect(records.runs.get(request.runId)?.cancelRequestedAt).toBeDefined();
    expect(records.runs.get(request.runId)?.status).toBe('unresolved');
  }, 10_000);

  it('leaves the stage unresolved even when the aborted body declares a clean failure', async () => {
    const request = inFlightRun('run-inflight-declared');
    const records = new InMemoryRunStore();
    const effects = new InMemoryEffectLedger();
    const sink = new InMemoryEventSink();
    const exec = new RunExecutor({
      tracer: new Tracer(),
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      eventLog: sink,
      effects,
      runs: records,
      handlers: {
        first: {
          run: (context) =>
            new Promise<{ detail: string }>((_resolve, reject) => {
              context.signal?.addEventListener(
                'abort',
                // A body may believe its own interruption was a clean refusal. The executor does not:
                // the call was cut short, so a declaration cannot make the effect known.
                () => reject(new StageOutcome('failed', 'the provider refused the write')),
                { once: true },
              );
            }),
        },
        second: { run: () => Promise.resolve({ detail: 'never' }) },
      },
      resolveProvenance: NO_PROVENANCE,
    });

    const cancel = setTimeout(() => {
      void records.requestCancel(request.runId, { actor: 'operator' }).catch(() => undefined);
    }, 20);
    const result = await exec.execute(request);
    clearTimeout(cancel);

    expect(result.status).toBe('unresolved');
    expect(result.stages[0]?.status).toBe('unresolved');
    // Not `stage.failed`: nothing was released, and the verdict says the effect is unknown.
    expect(sink.types()).toEqual(['run.started', 'stage.unresolved', 'run.finished']);
    expect(
      await effects.claim({ runId: request.runId, stageKey: 'first', effectKey: 'first' }, 'write', 'later'),
    ).toBe('stalled');
  }, 10_000);

  it('leaves a body that finishes before the intent arrives exactly as it was', async () => {
    const request = inFlightRun('run-inflight-quiet');
    const records = new InMemoryRunStore();
    const effects = new InMemoryEffectLedger();
    const sink = new InMemoryEventSink();
    const signals: (AbortSignal | undefined)[] = [];
    const exec = new RunExecutor({
      tracer: new Tracer(),
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      eventLog: sink,
      effects,
      runs: records,
      handlers: {
        first: {
          run: (context) => {
            signals.push(context.signal);
            return Promise.resolve({ detail: 'first done' });
          },
        },
        second: {
          run: (context) => {
            signals.push(context.signal);
            return Promise.resolve({ detail: 'second done' });
          },
        },
      },
      resolveProvenance: NO_PROVENANCE,
    });

    const result = await exec.execute(request);

    expect(result.status).toBe('succeeded');
    // Every stage body is given a live signal, and neither fires: an unaborted run is unchanged.
    expect(signals).toHaveLength(2);
    for (const signal of signals) {
      expect(signal).toBeDefined();
      expect(signal?.aborted).toBe(false);
    }
    expect(sink.types()).toEqual([
      'run.started',
      'stage.succeeded',
      'stage.succeeded',
      'run.finished',
    ]);
  });
});

/**
 * A handler whose body performs internal policy checks the way the built-in paths do — ask the engine,
 * then apply the stage approval to the answer (`coveredByStageApproval`) — and records what the executor
 * put on its context. Fakes only: no model, no sandbox, no inbox beyond `inbox()`.
 */
function internalSeams(
  policy: PolicyEngine,
  declared: readonly string[] | undefined,
  actions: readonly string[],
): {
  handler: StageHandler;
  approved: (ReadonlySet<string> | undefined)[];
  decisions: { action: string; result: PolicyResult }[];
} {
  const approved: (ReadonlySet<string> | undefined)[] = [];
  const decisions: { action: string; result: PolicyResult }[] = [];
  return {
    approved,
    decisions,
    handler: {
      ...(declared === undefined ? {} : { internalActions: declared }),
      run: (context) => {
        approved.push(context.approvedActions);
        for (const action of actions) {
          const decision = coveredByStageApproval(
            policy.authorize({ actor: 'agent:builder', action, resource: `fake:${action}` }),
            {
              action,
              stageKey: context.stageKey,
              approvedActions: context.approvedActions,
            },
          );
          decisions.push({ action, result: decision.result });
          if (decision.result !== 'allow') {
            // What the built-in paths do with a refusal: stop the stage, naming the action.
            return Promise.reject(
              new StageOutcome('failed', `internal ${action}: policy ${decision.result}`),
            );
          }
        }
        return Promise.resolve({ detail: 'internal effects ran' });
      },
    },
  };
}

/** The stage's own action is `write`, which the threshold below holds for a human. */
const internalRequest: RunRequest = {
  runId: 'run-internal',
  actor: 'agent:builder',
  kind: 'build',
  stages: [{ key: 'code', action: 'write', resource: 'workspace' }],
};

describe('a stage approval covers the internal actions its handler declares', () => {
  it('names them in the one approval and covers each of them for the attempt', async () => {
    const policy = new PolicyEngine({
      allowedActions: ['write', 'model_call', 'sandbox_exec'],
      approvalThreshold: 'write',
    });
    const { raised, approvals } = inbox('approved');
    const seams = internalSeams(policy, ['sandbox_exec', 'model_call', 'model_call'], [
      'model_call',
      'model_call',
      'sandbox_exec',
    ]);
    const { executor: exec } = executor({
      policy,
      handlers: { code: seams.handler },
      approvals,
    });

    const result = await exec.execute(internalRequest);

    // One question, and it says what answering it covers: the stage's operation and its declared
    // internal actions, de-duplicated and in a fixed order so a redelivery asks the identical question.
    expect(raised).toHaveLength(1);
    expect(raised[0]?.operations).toEqual([
      expect.stringMatching(/^write on workspace \(stage code; request [0-9a-f]{16}\)$/),
      "internal action 'model_call' performed by stage 'code'",
      "internal action 'sandbox_exec' performed by stage 'code'",
    ]);
    expect(raised[0]?.gateKey).toBe('policy');
    // Three internal checks, one approval, and every check that was declared came back allowed.
    expect(seams.decisions).toEqual([
      { action: 'model_call', result: 'allow' },
      { action: 'model_call', result: 'allow' },
      { action: 'sandbox_exec', result: 'allow' },
    ]);
    expect([...(seams.approved[0] ?? [])].sort()).toEqual(['model_call', 'sandbox_exec']);
    expect(result.status).toBe('succeeded');
    expect(result.stages[0]?.detail).toBe('internal effects ran');
  });

  it('leaves an internal action the handler did not declare held', async () => {
    const policy = new PolicyEngine({
      allowedActions: ['write', 'model_call', 'egress'],
      approvalThreshold: 'write',
    });
    const seams = internalSeams(policy, ['model_call'], ['model_call', 'egress']);
    const { executor: exec } = executor({
      policy,
      handlers: { code: seams.handler },
      approvals: inbox('approved').approvals,
    });

    const result = await exec.execute(internalRequest);

    // The approval named only the declared action, so it covers only that one: the egress check is still
    // a gate nobody answered and the stage fails, exactly as it did before this change.
    expect(seams.decisions).toEqual([
      { action: 'model_call', result: 'allow' },
      { action: 'egress', result: 'require_approval' },
    ]);
    expect(result.status).toBe('failed');
    expect(result.stages[0]?.detail).toBe('internal egress: policy require_approval');
  });

  it('makes no internal call when the operator denies the stage', async () => {
    const policy = new PolicyEngine({
      allowedActions: ['write', 'model_call'],
      approvalThreshold: 'write',
    });
    const seams = internalSeams(policy, ['model_call'], ['model_call']);
    const { executor: exec } = executor({
      policy,
      handlers: { code: seams.handler },
      approvals: inbox('denied', 'alice').approvals,
    });

    const result = await exec.execute(internalRequest);

    expect(seams.decisions).toEqual([]);
    expect(seams.approved).toEqual([]);
    expect(result.stages[0]?.status).toBe('denied');
    expect(result.stages[0]?.detail).toMatch(/^alice denied the approval this stage needed/);
  });

  it('asks for each stage that declares a gated action, and carries nothing between them', async () => {
    const policy = new PolicyEngine({
      allowedActions: ['read', 'write', 'model_call'],
      approvalThreshold: 'write',
    });
    const gated = internalSeams(policy, ['model_call'], ['model_call']);
    const ungated = internalSeams(policy, ['model_call'], ['model_call']);
    const { raised, approvals } = answered('approved', 'denied');
    const { executor: exec } = executor({
      policy,
      handlers: { code: gated.handler, review: ungated.handler },
      approvals,
    });

    const result = await exec.execute({
      ...internalRequest,
      stages: [
        { key: 'code', action: 'write', resource: 'workspace' },
        // `read` is below the threshold, so this stage is allowed outright — but it declares a
        // `model_call` the threshold holds, so the boundary asks about it rather than letting an
        // allowed stage spend on a model. It is a **second** question: nothing about the first stage's
        // approval answers it, and this operator denies it.
        { key: 'review', action: 'read', resource: 'model:reviewer' },
      ],
    });

    expect(raised.map((question) => question.stageId)).toEqual(['code', 'review']);
    expect(gated.decisions).toEqual([{ action: 'model_call', result: 'allow' }]);
    expect([...(gated.approved[0] ?? [])]).toEqual(['model_call']);
    // The denied stage never ran a body, so it saw no approved set at all.
    expect(ungated.approved).toEqual([]);
    expect(ungated.decisions).toEqual([]);
    expect(result.stages.map((stage) => stage.status)).toEqual(['succeeded', 'denied']);
    expect(result.status).toBe('failed');
  });

  it('still denies an internal action when a kill switch engages after the approval', async () => {
    // Read once per decision: the stage's own, the one the approval causes, and then the internal check
    // — so the switch is engaged for the first internal decision and not before it.
    let decisions = 0;
    const policy = new PolicyEngine({
      allowedActions: ['write', 'model_call'],
      approvalThreshold: 'write',
      liveKillSwitches: () => {
        decisions += 1;
        return decisions > 2
          ? [{ enabled: true, scope: 'global', scopeRef: null, reason: 'engaged while the stage ran' }]
          : [];
      },
    });
    const seams = internalSeams(policy, ['model_call'], ['model_call']);
    const { executor: exec } = executor({
      policy,
      handlers: { code: seams.handler },
      approvals: inbox('approved').approvals,
    });

    const result = await exec.execute(internalRequest);

    // The approval is on the context and the action is declared, and it changes nothing: a refusal is a
    // refusal, decided before the approval is ever read.
    expect([...(seams.approved[0] ?? [])]).toEqual(['model_call']);
    expect(seams.decisions).toEqual([{ action: 'model_call', result: 'deny' }]);
    expect(result.status).toBe('failed');
    expect(result.stages[0]?.detail).toBe('internal model_call: policy deny');
  });

  it('keeps the previous behaviour for a handler that declares nothing', async () => {
    const policy = new PolicyEngine({
      allowedActions: ['write', 'model_call'],
      approvalThreshold: 'write',
    });
    const seams = internalSeams(policy, undefined, ['model_call']);
    const { raised, approvals } = inbox('approved');
    const { executor: exec } = executor({
      policy,
      handlers: { code: seams.handler },
      approvals,
    });

    const result = await exec.execute(internalRequest);

    // The approval is the stage's alone: the attempt carries no approved set, and the internal check is
    // an unanswered gate, so the stage fails — the behaviour FA-013 recorded before this change.
    expect(raised[0]?.operations).toEqual([
      expect.stringMatching(/^write on workspace \(stage code; request [0-9a-f]{16}\)$/),
    ]);
    expect(seams.approved).toEqual([undefined]);
    expect(seams.decisions).toEqual([{ action: 'model_call', result: 'require_approval' }]);
    expect(result.status).toBe('failed');
  });
});

/**
 * The boundary itself, for a stage whose **own** action the policy allows: a `read` stage under a
 * `write` threshold is allowed outright, and before this change its declared `model_call` was then held
 * inside the body and failed the stage. The boundary now asks about the actions the handler declared it
 * will perform — one question, answered once, covering the stage and what it does. Fakes only.
 */
describe('a stage boundary asks about the declared internal actions it is about to perform', () => {
  /** `read` is below a `write` threshold: this stage is allowed without a human being asked. */
  const boundaryRequest: RunRequest = {
    runId: 'run-boundary',
    actor: 'agent:builder',
    kind: 'build',
    stages: [{ key: 'review', action: 'read', resource: 'model:reviewer' }],
  };

  /** The executor over a ledger this test can inspect, so "no claim" is a fact and not an inference. */
  function wired(
    handler: StageHandler,
    policy: Authorizer,
    approvals?: ApprovalHandoff,
  ): { exec: RunExecutor; sink: InMemoryEventSink; unclaimed: () => Promise<boolean> } {
    const sink = new InMemoryEventSink();
    const effects = new InMemoryEffectLedger();
    return {
      sink,
      exec: new RunExecutor({
        tracer: new Tracer(),
        policy,
        eventLog: sink,
        effects,
        runs: new InMemoryRunStore(),
        handlers: { review: handler },
        resolveProvenance: NO_PROVENANCE,
        ...(approvals === undefined ? {} : { approvals }),
      }),
      unclaimed: async () =>
        (await effects.claim(
          { runId: boundaryRequest.runId, stageKey: 'review', effectKey: 'review' },
          'read',
          'observer',
        )) === 'claimed',
    };
  }

  it('asks once, naming the declared action, and covers it once approved', async () => {
    const policy = new PolicyEngine({
      allowedActions: ['read', 'model_call'],
      approvalThreshold: 'write',
    });
    const seams = internalSeams(policy, ['model_call'], ['model_call', 'model_call']);
    const { raised, approvals } = inbox('approved');
    const { exec } = wired(seams.handler, policy, approvals);

    const result = await exec.execute(boundaryRequest);

    // One question, and it says what answering it covers: the stage's own operation and the action the
    // handler declared. The gate text the engine gave is the evidence, so the operator reads why.
    expect(raised).toEqual([
      {
        stageId: 'review',
        gateKey: 'policy',
        operations: [
          expect.stringMatching(/^read on model:reviewer \(stage review; request [0-9a-f]{16}\)$/),
          "internal action 'model_call' performed by stage 'review'",
        ],
        evidence: [
          "stage 'review' declares the internal action 'model_call', which requires approval: " +
            "write action 'model_call' is at or above the approval threshold (write)",
        ],
      },
    ]);
    // Two internal checks, one approval, and the set the body reads is that approval's.
    expect(seams.decisions).toEqual([
      { action: 'model_call', result: 'allow' },
      { action: 'model_call', result: 'allow' },
    ]);
    expect([...(seams.approved[0] ?? [])]).toEqual(['model_call']);
    expect(result.status).toBe('succeeded');
    expect(result.stages[0]?.detail).toBe('internal effects ran');
  });

  it('runs no body and claims nothing when the operator denies the boundary question', async () => {
    const policy = new PolicyEngine({
      allowedActions: ['read', 'model_call'],
      approvalThreshold: 'write',
    });
    const seams = internalSeams(policy, ['model_call'], ['model_call']);
    const { exec, unclaimed } = wired(seams.handler, policy, inbox('denied', 'alice').approvals);

    const result = await exec.execute(boundaryRequest);

    expect(seams.approved).toEqual([]);
    expect(seams.decisions).toEqual([]);
    expect(await unclaimed()).toBe(true);
    expect(result.stages[0]?.status).toBe('denied');
    expect(result.stages[0]?.detail).toMatch(
      /^alice denied the approval this stage needed: stage 'review' declares the internal action 'model_call'/,
    );
    expect(result.status).toBe('failed');
  });

  it('denies the stage before the claim and the body when the probe itself is refused', async () => {
    // The stage's own action is allowed and `model_call` is not — the allowlist refusing it. Nothing is
    // raised for a refusal: an approval cannot answer a deny.
    const policy = new PolicyEngine({ allowedActions: ['read'] });
    const seams = internalSeams(policy, ['model_call'], ['model_call']);
    const { raised, approvals } = inbox('approved');
    const { exec, unclaimed } = wired(seams.handler, policy, approvals);

    const result = await exec.execute(boundaryRequest);

    expect(raised).toEqual([]);
    expect(seams.approved).toEqual([]);
    expect(seams.decisions).toEqual([]);
    expect(await unclaimed()).toBe(true);
    expect(result.stages[0]?.status).toBe('denied');
    expect(result.stages[0]?.detail).toBe(
      "stage 'review' is denied before its body ran: the internal action it declared, 'model_call', " +
        "is denied — deny-by-default: action 'model_call' is not allowed",
    );
    expect(result.status).toBe('failed');
  });

  it('changes nothing when the policy allows the declared action too', async () => {
    // `live-system` is above both `read` and `model_call`, so neither the stage nor its declaration is
    // held: no question, no approved set, and the body runs exactly as it did before.
    const policy = new PolicyEngine({
      allowedActions: ['read', 'model_call'],
      approvalThreshold: 'live-system',
    });
    const seams = internalSeams(policy, ['model_call'], ['model_call']);
    const { raised, approvals } = inbox('approved');
    const { exec, sink } = wired(seams.handler, policy, approvals);

    const result = await exec.execute(boundaryRequest);

    expect(raised).toEqual([]);
    expect(seams.approved).toEqual([undefined]);
    expect(seams.decisions).toEqual([{ action: 'model_call', result: 'allow' }]);
    expect(result.status).toBe('succeeded');
    expect(sink.types()).toEqual(['run.started', 'stage.succeeded', 'run.finished']);
  });

  it('does not probe again when the stage itself is already held', async () => {
    const engine = new PolicyEngine({
      allowedActions: ['write', 'model_call'],
      approvalThreshold: 'write',
    });
    const asked: string[] = [];
    const policy: Authorizer = {
      authorize: (input) => {
        asked.push(input.action);
        return engine.authorize(input);
      },
    };
    const seams = internalSeams(engine, ['model_call'], ['model_call']);
    const { raised, approvals } = inbox('approved');
    const { exec } = wired(seams.handler, policy, approvals);

    const result = await exec.execute({
      ...boundaryRequest,
      stages: [{ key: 'review', action: 'write', resource: 'workspace' }],
    });

    // The stage's own decision, then the re-authorization the approval causes — and no probe: the one
    // question already named the declared action, so a second set of decisions would decide nothing.
    expect(asked).toEqual(['write', 'write']);
    expect(raised).toHaveLength(1);
    expect(raised[0]?.operations).toEqual([
      expect.stringMatching(/^write on workspace \(stage review; request [0-9a-f]{16}\)$/),
      "internal action 'model_call' performed by stage 'review'",
    ]);
    expect(seams.decisions).toEqual([{ action: 'model_call', result: 'allow' }]);
    expect(result.status).toBe('succeeded');
  });
});
