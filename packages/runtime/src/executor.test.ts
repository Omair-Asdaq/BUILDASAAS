import { describe, expect, it } from 'vitest';
import { InMemoryKnowledgeStore, MemoryGovernor } from '@buildasaas/memory';
import { PolicyEngine } from '@buildasaas/policy';
import { Tracer } from '@buildasaas/observability';
import type { Trace } from '@buildasaas/observability';
import type { TrustLabel } from '@buildasaas/shared-types';

import {
  InMemoryEffectLedger,
  InMemoryEventSink,
  InMemoryRunStore,
  NO_PROVENANCE,
  RunExecutor,
} from './index.js';
import { StageOutcome } from './stage-outcome.js';
import type {
  ApprovalHandoff,
  EffectLedger,
  MeshOrchestrator,
  RunRequest,
  StageHandler,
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

const request: RunRequest = {
  runId: 'run-1',
  actor: 'agent:devops',
  kind: 'build',
  stages: [{ key: 'scaffold', action: 'sandbox_exec', resource: 'repo:x' }],
};

describe('run executor', () => {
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
        operations: ['sandbox_exec on repo:x (stage scaffold)'],
        evidence: ["write action 'sandbox_exec' is at or above the approval threshold (write)"],
      },
    ]);
    expect(result.status).toBe('succeeded');
    expect(result.stages[0]?.decision.reason).toMatch(/a recorded approval covers it/);
    expect(sink.types()).toEqual(['run.started', 'stage.succeeded', 'run.finished']);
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
 * A rejection from the executor's own infrastructure (`runs.start`, `policy.authorize`,
 * `effects.claim`, a pre-termination `eventLog.append`) is not a stage failure and must not leave the
 * run stranded `running` with an open span — the run would look forever in flight (F2/R55).
 */
describe('executor infrastructure failures', () => {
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
    options: { recorded?: string | null } = {},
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
});
