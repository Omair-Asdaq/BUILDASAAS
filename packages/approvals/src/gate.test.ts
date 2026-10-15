import { describe, expect, it } from 'vitest';
import { ApprovalGate, authorizeDecision } from './index.js';
import type { ApprovalGateOptions } from './index.js';

function baseInput(): Parameters<ApprovalGate['raise']>[0] {
  return {
    runId: 'run-1',
    stageId: 'stage-7.3',
    gateKey: 'release',
    operations: ['kubectl apply -f release.yaml'],
    requiredRoles: ['release-manager'],
  };
}

/** A role resolver stands in for the identity provider: roles are never taken from the request. */
const roles: ApprovalGateOptions = {
  resolveRoles: (actor) => (actor === 'alice' ? ['release-manager'] : ['viewer']),
};

describe('approval gate', () => {
  it('blocks until a human decides, then records actor and rationale', async () => {
    const gate = new ApprovalGate(() => Date.now(), roles);
    const pendingResult = gate.raise(baseInput());
    expect(gate.pendingRequests()).toHaveLength(1);

    const id = gate.pendingRequests()[0]?.id ?? '';
    gate.decide(id, { actor: 'alice', outcome: 'approved', rationale: 'looks good' });

    const { record } = await pendingResult;
    expect(record.outcome).toBe('approved');
    expect(record.actor).toBe('alice');
    expect(record.role).toBe('release-manager');
    expect(record.rationale).toBe('looks good');
    expect(gate.pendingRequests()).toHaveLength(0);
  });

  it('authorizes on resolved roles, never on a self-declared one', async () => {
    const gate = new ApprovalGate(() => Date.now(), roles);
    const pendingResult = gate.raise(baseInput());
    const id = gate.pendingRequests()[0]?.id ?? '';

    // 'bob' resolves to 'viewer' — not permitted, whatever the caller claims.
    expect(() => gate.decide(id, { actor: 'bob', outcome: 'approved', rationale: 'lgtm' })).toThrow(
      /not permitted/,
    );

    gate.decide(id, { actor: 'alice', outcome: 'denied', rationale: 'risky' });
    await expect(pendingResult).resolves.toMatchObject({ record: { outcome: 'denied' } });
  });

  it('refuses a role-restricted gate when no resolver is configured', async () => {
    const gate = new ApprovalGate();
    // A short timeout, and the request is drained: raising one with the default timeout and never
    // deciding it leaks a five-minute timer.
    const pending = gate.raise({ ...baseInput(), timeoutMs: 5 });
    const id = gate.pendingRequests()[0]?.id ?? '';
    expect(() => gate.decide(id, { actor: 'alice', outcome: 'approved', rationale: 'ok' })).toThrow(
      /role resolver is required/,
    );
    await expect(pending).resolves.toMatchObject({ record: { outcome: 'escalated' } });
  });

  it('requires explicit operations (Lies-in-the-Loop defense)', async () => {
    const gate = new ApprovalGate();
    await expect(gate.raise({ ...baseInput(), operations: [] })).rejects.toThrow(/operations/);
  });

  it('escalates on timeout', async () => {
    const gate = new ApprovalGate();
    const result = await gate.raise({ ...baseInput(), timeoutMs: 5 });
    expect(result.record.outcome).toBe('escalated');
    expect(result.record.actor).toBeNull();
  });

  it('reports latency and override rate', async () => {
    let clock = 1_000;
    const gate = new ApprovalGate(() => (clock += 100), roles);

    const first = gate.raise(baseInput());
    gate.decide(gate.pendingRequests()[0]?.id ?? '', { actor: 'alice', outcome: 'denied', rationale: 'no' });
    await first;

    const second = gate.raise(baseInput());
    gate.decide(gate.pendingRequests()[0]?.id ?? '', { actor: 'alice', outcome: 'approved', rationale: 'yes' });
    await second;

    const stats = gate.stats();
    expect(stats.decided).toBe(2);
    expect(stats.overrides).toBe(1);
    expect(stats.overrideRate).toBeCloseTo(0.5);
    expect(stats.averageLatencyMs).toBeGreaterThan(0);
  });
});

describe('authorizeDecision', () => {
  const gate = { gateKey: 'release', requiredRoles: ['release-manager'] };

  it('returns the matched role for a permitted actor', () => {
    expect(authorizeDecision(gate, 'alice', roles.resolveRoles)).toBe('release-manager');
  });

  it('refuses an actor without a required role', () => {
    expect(() => authorizeDecision(gate, 'bob', roles.resolveRoles)).toThrow(/not permitted/);
  });

  it('refuses a role-restricted gate with no resolver, rather than allowing it', () => {
    expect(() => authorizeDecision(gate, 'alice', undefined)).toThrow(/role resolver is required/);
  });

  it('lets anyone decide an unrestricted gate, recording a resolved role when there is one', () => {
    const open = { gateKey: 'note', requiredRoles: [] };
    expect(authorizeDecision(open, 'alice', roles.resolveRoles)).toBe('release-manager');
    expect(authorizeDecision(open, 'carol', undefined)).toBeNull();
  });
});
