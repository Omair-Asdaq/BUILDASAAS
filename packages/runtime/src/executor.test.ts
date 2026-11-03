import { describe, expect, it } from 'vitest';
import { InMemoryKnowledgeStore, MemoryGovernor } from '@buildasaas/memory';
import { PolicyEngine } from '@buildasaas/policy';
import { Tracer } from '@buildasaas/observability';
import type { Trace } from '@buildasaas/observability';
import type { TrustLabel } from '@buildasaas/shared-types';

import {
  CANCEL_POLL_INTERVAL_MS,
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
