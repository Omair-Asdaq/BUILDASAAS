// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it, vi } from 'vitest';
import { decideCanary } from '../snapshot/src/canary.js';
import type { CanaryInput } from '../snapshot/src/canary.js';

function input(overrides: Partial<CanaryInput> = {}): CanaryInput {
  return {
    deploymentId: 'dep-9',
    canary: { errorRate: 0.01, p95Ms: 210, requests: 5000 },
    baseline: { errorRate: 0.01, p95Ms: 200 },
    minRequests: 1000,
    approval: { operation: 'promote', deploymentId: 'dep-9' },
    promote: vi.fn(() => Promise.resolve()),
    abort: vi.fn(() => Promise.resolve()),
    probeHealth: vi.fn(() => Promise.resolve({ healthy: true })),
    ...overrides,
  };
}

describe('canary promotion gate', () => {
  it('keeps observing until there are enough requests, calling nothing', async () => {
    const run = input({ canary: { errorRate: 0.5, p95Ms: 9000, requests: 10 } });
    expect(await decideCanary(run)).toEqual({ state: 'observing' });
    expect(run.promote).not.toHaveBeenCalled();
    expect(run.abort).not.toHaveBeenCalled();
  });

  it('aborts a canary whose error rate or latency regressed, without an approval', async () => {
    const errors = input({ canary: { errorRate: 0.05, p95Ms: 200, requests: 5000 }, approval: null });
    expect(await decideCanary(errors)).toEqual({ state: 'aborted' });
    expect(errors.abort).toHaveBeenCalledTimes(1);
    expect(errors.promote).not.toHaveBeenCalled();

    const slow = input({ canary: { errorRate: 0.01, p95Ms: 260, requests: 5000 } });
    expect(await decideCanary(slow)).toEqual({ state: 'aborted' });
    expect(slow.promote).not.toHaveBeenCalled();
  });

  it('waits for an approval naming this deployment before promoting a healthy canary', async () => {
    for (const approval of [null, { operation: 'deploy', deploymentId: 'dep-9' }, { operation: 'promote', deploymentId: 'dep-1' }]) {
      const run = input({ approval });
      expect(await decideCanary(run)).toEqual({ state: 'awaiting_approval' });
      expect(run.promote).not.toHaveBeenCalled();
      expect(run.abort).not.toHaveBeenCalled();
    }
  });

  it('promotes with the approval and reports success only after a healthy probe', async () => {
    const run = input({ canary: { errorRate: 0.015, p95Ms: 230, requests: 5000 } });
    expect(await decideCanary(run)).toEqual({ state: 'promoted', verified: true });
    expect(run.promote).toHaveBeenCalledTimes(1);
    expect(run.probeHealth).toHaveBeenCalledTimes(1);
  });

  it('aborts and reports unresolved when the probe after promotion fails', async () => {
    const unhealthy = input({ probeHealth: vi.fn(() => Promise.resolve({ healthy: false })) });
    const outcome = await decideCanary(unhealthy);
    expect(outcome.state).toBe('unresolved');
    expect(unhealthy.abort).toHaveBeenCalledTimes(1);

    const broken = input({ probeHealth: vi.fn(() => Promise.reject(new Error('probe timeout'))) });
    expect((await decideCanary(broken)).state).toBe('unresolved');
    expect(broken.abort).toHaveBeenCalledTimes(1);
  });

  it('carries a failing port into the outcome instead of swallowing it', async () => {
    const run = input({ promote: vi.fn(() => Promise.reject(new Error('registry unavailable'))) });
    expect(await decideCanary(run)).toMatchObject({ state: 'unresolved', detail: expect.stringMatching(/registry unavailable/) });
    const abortFails = input({
      canary: { errorRate: 0.2, p95Ms: 200, requests: 5000 },
      abort: vi.fn(() => Promise.reject(new Error('abort rejected'))),
    });
    expect(await decideCanary(abortFails)).toMatchObject({ state: 'unresolved', detail: expect.stringMatching(/abort rejected/) });
  });
});
