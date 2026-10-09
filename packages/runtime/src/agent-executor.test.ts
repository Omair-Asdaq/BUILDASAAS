import { describe, expect, it } from 'vitest';
import { Tracer } from '@buildasaas/observability';
import { InMemoryEffectLedger, InMemoryEventSink, InMemoryRunStore, NO_PROVENANCE, RunExecutor } from './index.js';
import type { MeshOrchestrator, RunRequest } from './index.js';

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

describe('run executor over the agent mesh', () => {
  it('dispatches a capable stage through the orchestrator and records the review', async () => {
    const calls: string[] = [];
    const orchestrator: MeshOrchestrator = {
      runStage: (stage) => {
        calls.push(`${stage.capability}:${stage.skillId}`);
        return Promise.resolve({ producerId: 'agent:backend', reviewerId: 'agent:critic', score: 0.9, accepted: true });
      },
    };
    const executor = new RunExecutor({ ...base(), eventLog: new InMemoryEventSink(), orchestrator });

    const result = await executor.execute(request(meshStage));
    expect(calls).toEqual(['implement-api:build-api']);
    expect(result.status).toBe('succeeded');
    expect(result.stages[0]?.detail).toContain('agent:backend -> agent:critic');
  });

  it('reports an unresolved stage when the adversarial review rejects it', async () => {
    const orchestrator: MeshOrchestrator = {
      runStage: () => Promise.resolve({ producerId: 'agent:backend', reviewerId: 'agent:critic', score: 0.2, accepted: false }),
    };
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
