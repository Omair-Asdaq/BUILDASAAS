import { describe, expect, it } from 'vitest';
import { InMemoryKnowledgeStore, MemoryGovernor } from '@buildasaas/memory';
import type { RosterExecutor } from '@buildasaas/agent-runtime';
import { InMemoryEffectLedger, InMemoryEventSink, InMemoryRunStore, NO_PROVENANCE } from '@buildasaas/runtime';
import { buildAgentExecutor } from './index.js';

const policy = { authorize: () => ({ result: 'allow' as const, reason: 'ok', at: 'now' }) };
const fakeWorker = (score: number): RosterExecutor => (card, skillId, payload) =>
  Promise.resolve(skillId === 'review-artifact' ? { score } : { by: card.id, skillId, payload });

function deps() {
  return {
    policy,
    eventLog: new InMemoryEventSink(),
    effects: new InMemoryEffectLedger(),
    runs: new InMemoryRunStore(),
    handlers: {},
    resolveProvenance: NO_PROVENANCE,
  };
}

describe('orchestrator app wiring', () => {
  it('does not report simulated default roster work as successful', async () => {
    const executor = buildAgentExecutor(deps());
    const result = await executor.execute({
      runId: 'placeholder', actor: 'agent:orchestrator', kind: 'build',
      stages: [{ key: 'build-api', action: 'write', resource: 'workspace', capability: 'implement-api',
        skillId: 'build-api', params: {} }],
    });
    expect(result.status).not.toBe('succeeded');
  });

  it('runs a capable stage through the mesh with an explicit fake reviewer', async () => {
    const executor = buildAgentExecutor(
      deps(),
      fakeWorker(0.9),
      { verifierScore: 0.9 },
    );

    const result = await executor.execute({
      runId: 'run-1',
      actor: 'agent:orchestrator',
      kind: 'build',
      stages: [
        { key: 'build-api', action: 'write', resource: 'workspace', capability: 'implement-api', skillId: 'build-api', params: {} },
      ],
    });

    expect(result.status).toBe('succeeded');
    expect(result.stages[0]?.detail).toContain('agent:backend -> agent:critic');
  });

  it('rejects a capable stage that fails review', async () => {
    const executor = buildAgentExecutor(
      deps(),
      fakeWorker(0.1),
      { verifierScore: 0.1 },
    );

    const result = await executor.execute({
      runId: 'run-2',
      actor: 'agent:orchestrator',
      kind: 'build',
      stages: [
        { key: 'build-api', action: 'write', resource: 'workspace', capability: 'implement-api', skillId: 'build-api', params: {} },
      ],
    });

    // Unresolved, not failed: the review rejection is a body failure on a stage that has not declared
    // itself retry-safe, so whether it applied an effect is unknown.
    expect(result.status).toBe('unresolved');
    expect(result.stages[0]?.detail).toMatch(/adversarial review rejected/);
  });

  it('records an observation when a governor is wired (A2)', async () => {
    const store = new InMemoryKnowledgeStore();
    const memory = new MemoryGovernor({ store });

    const executor = buildAgentExecutor(
      deps(),
      fakeWorker(0.9),
      { verifierScore: 0.9, memory, projectId: 'p1' },
    );

    const result = await executor.execute({
      runId: 'run-3',
      actor: 'agent:orchestrator',
      kind: 'build',
      stages: [
        { key: 'build-api', action: 'write', resource: 'workspace', capability: 'implement-api', skillId: 'build-api', params: {} },
      ],
    });

    expect(result.status).toBe('succeeded');
    const items = await store.allItems();
    expect(items.some((item) => item.statement.includes("stage 'build-api' was accepted"))).toBe(true);
  });
});
