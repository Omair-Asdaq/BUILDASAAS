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
  EffectLedger,
  MeshOrchestrator,
  RunRequest,
  StageApprovalHandoff,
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
  /** The durable inbox a `require_approval` verdict reaches. */
  approvals?: StageApprovalHandoff;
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
      ...(options.approvals === undefined ? {} : { approvals: options.approvals }),
      resolveProvenance:
        provenance === undefined
          ? NO_PROVENANCE
          : (id: string) => Promise.resolve(provenance[id] ?? null),
    }),
  };
}

/** A handoff that answers immediately, recording what it was asked to raise. */
function answerWith(
  outcome: 'approved' | 'denied' | 'edited' | 'escalated',
  seen: {
    runId: string;
    stageId: string;
    gateKey: string;
    operations: string[];
    evidence?: string[];
  }[],
): StageApprovalHandoff {
  return {
    raise: (input) => {
      seen.push(input);
      return Promise.resolve({
        record: {
          id: 'approval-1',
          outcome,
          actor: 'human:ops',
          rationale: outcome === 'denied' ? 'not today' : null,
        },
      });
    },
  };
}

const request: RunRequest = {
  runId: 'run-1',
  actor: 'agent:devops',
  kind: 'build',
  stages: [{ key: 'scaffold', action: 'sandbox_exec', resource: 'repo:x' }],
};

describe('run executor', () => {
  it('passes recorded product ownership separately from caller-controlled stage params', async () => {
    let product: string | undefined;
    const { executor: exec } = executor({
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      handlers: { scaffold: { run: (context) => { product = context.productId; return Promise.resolve({ detail: 'done' }); } } },
    });
    const result = await exec.execute({ ...request, productId: 'project-a', stages: [{ ...request.stages[0]!, params: { projectId: 'project-b' } }] });
    expect(result.status).toBe('succeeded');
    expect(product).toBe('project-a');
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

  it('blocks on a stage requiring approval when no approval handoff is configured', async () => {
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
    expect(result.status).toBe('unresolved');
  });

  it('raises the exact operation and runs the stage once a human approves it', async () => {
    const seen: Parameters<StageApprovalHandoff['raise']>[0][] = [];
    let ran = false;
    const { executor: exec, sink } = executor({
      policy: new PolicyEngine({ allowedActions: ['deploy'] }),
      handlers: {
        scaffold: {
          run: () => {
            ran = true;
            return Promise.resolve({ detail: 'deployed' });
          },
        },
      },
      provenance: { 'prov-1': 'trusted' },
      approvals: answerWith('approved', seen),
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

    expect(ran).toBe(true);
    expect(result.status).toBe('succeeded');
    expect(result.stages[0]?.status).toBe('succeeded');
    expect(seen).toEqual([
      {
        runId: 'run-1',
        stageId: 'scaffold',
        gateKey: 'stage',
        operations: ['deploy on prod'],
        evidence: ["irreversible action 'deploy' requires confirmation"],
      },
    ]);
    expect(sink.types()).toEqual([
      'run.started',
      'stage.approval_granted',
      'stage.succeeded',
      'run.finished',
    ]);
  });

  it('denies the stage when the operator denies the approval, and runs no effect', async () => {
    const seen: Parameters<StageApprovalHandoff['raise']>[0][] = [];
    let ran = false;
    const { executor: exec, sink } = executor({
      policy: new PolicyEngine({ allowedActions: ['deploy'] }),
      handlers: {
        scaffold: {
          run: () => {
            ran = true;
            return Promise.resolve({ detail: 'deployed' });
          },
        },
      },
      provenance: { 'prov-1': 'trusted' },
      approvals: answerWith('denied', seen),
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

    expect(ran).toBe(false);
    expect(result.status).toBe('failed');
    expect(result.stages[0]?.status).toBe('denied');
    expect(result.stages[0]?.detail).toMatch(/denied by human:ops: not today/);
    expect(sink.types()).toEqual(['run.started', 'stage.denied', 'run.finished']);
  });

  it('keeps the stage blocked when the approval escalates without a decision', async () => {
    const seen: Parameters<StageApprovalHandoff['raise']>[0][] = [];
    let ran = false;
    const { executor: exec } = executor({
      policy: new PolicyEngine({ allowedActions: ['deploy'] }),
      handlers: {
        scaffold: {
          run: () => {
            ran = true;
            return Promise.resolve({ detail: 'deployed' });
          },
        },
      },
      provenance: { 'prov-1': 'trusted' },
      approvals: answerWith('escalated', seen),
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

    expect(ran).toBe(false);
    expect(result.status).toBe('unresolved');
    expect(result.stages[0]?.status).toBe('blocked');
    expect(result.stages[0]?.detail).toMatch(/escalated/);
  });

  it('records a failed handler and halts, when the stage declares itself retry-safe', async () => {
    const { executor: exec, sink } = executor({
      policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
      handlers: {
        scaffold: { run: () => Promise.reject(new Error('boom')) },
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
    return {
      sink,
      executor: new RunExecutor({
        tracer: new Tracer(),
        policy: new PolicyEngine({ allowedActions: ['sandbox_exec'] }),
        eventLog: sink,
        effects: new InMemoryEffectLedger(),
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

  it('reports a declared failure as failed, and releases the claim so a retry may run', async () => {
    let runs = 0;
    const { executor: exec, sink } = declaredExecutor({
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

    // The claim was released, so a redelivery is allowed to re-attempt it.
    await exec.execute(stage(true));
    expect(runs).toBe(2);
  });

  it('reports a declared unknown as unresolved, not failed, and keeps the claim', async () => {
    let runs = 0;
    const { executor: exec, sink } = declaredExecutor({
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
    const again = await exec.execute(stage(true));
    expect(again.stages[0]?.status).toBe('unresolved');
    expect(again.stages[0]?.detail).toMatch(/holds this effect/);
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
      'body failed and the stage is not declared retrySafe: plain boom',
    );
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
