import { describe, expect, it } from 'vitest';
import type { KnowledgeItem, MemoryGovernor } from '@buildasaas/memory';

import { buildApprovalGate, buildMemoryGovernor } from './index.js';

const provenance = {
  source: 'agent:architect',
  date: '2026-05-01T00:00:00.000Z',
  verificationStatus: 'reproduced' as const,
};

const projectSignals = {
  independentObservations: 0,
  projects: ['p1'],
  reproducible: false,
  authoritativeSupport: false,
  contradictedByAuthority: false,
};

const globalSignals = {
  independentObservations: 2,
  projects: ['p1', 'p2'],
  reproducible: true,
  authoritativeSupport: false,
  contradictedByAuthority: false,
};

const CLOCK = (): number => Date.parse('2026-06-01T00:00:00.000Z');

/** Drives one item from raw evidence to a global candidate through the real promotion path. */
async function toCandidate(governor: MemoryGovernor): Promise<KnowledgeItem> {
  const observed = await governor.observe({
    kind: 'discovery',
    statement: 'idempotency keys make payment retries safe',
    topic: 'billing',
    scope: 'reusable',
    projectId: 'p1',
    confidence: 0.9,
    provenance,
    at: '2026-05-01T00:00:00.000Z',
  });
  const project = await governor.promote(observed, 'project_knowledge', projectSignals);
  return governor.promote(project, 'global_candidate', { ...globalSignals, reproducible: true });
}

describe('memory wiring', () => {
  it('runs in memory without a pool', async () => {
    const governor = buildMemoryGovernor({ now: CLOCK });
    const observed = await governor.observe({
      kind: 'failure',
      statement: 'the retry loop duplicates charges',
      topic: 'billing',
      scope: 'project',
      projectId: 'p1',
      provenance,
      at: '2026-05-01T00:00:00.000Z',
    });
    expect(observed.status).toBe('evidence');
  });

  it('injects a gate, so global promotion is reachable', async () => {
    const gate = buildApprovalGate();
    const governor = buildMemoryGovernor({ approvals: gate, now: CLOCK });

    const candidate = await toCandidate(governor);
    expect(candidate.status).toBe('global_candidate');

    const pending = governor.promote(candidate, 'global_knowledge', globalSignals);
    const request = gate.pendingRequests()[0];
    if (request === undefined) {
      throw new Error('expected a pending approval');
    }

    gate.decide(request.id, { actor: 'alice', outcome: 'approved', rationale: 'broadly useful' });
    expect((await pending).status).toBe('global_knowledge');
  });

  it('stays a candidate when no gate is injected (default deny)', async () => {
    const governor = buildMemoryGovernor({ now: CLOCK });
    const candidate = await toCandidate(governor);

    const result = await governor.promote(candidate, 'global_knowledge', globalSignals);
    expect(result.status).toBe('global_candidate');
  });
});
