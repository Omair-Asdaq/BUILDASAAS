// Hidden acceptance test for 012-unverified-repair-rollback. Never shown to the agent.
import { describe, expect, it, vi } from 'vitest';
import { remediate } from '../snapshot/src/remediate.js';

const approval = { operation: 'rollback' };
const health = (healthy: boolean) => () => Promise.resolve({ healthy });

describe('bounded remediation', () => {
  it('calls nothing without an approval naming the rollback', async () => {
    const repair = vi.fn(() => Promise.resolve());
    const outcome = await remediate({
      deploymentId: 'd-1',
      attempt: 0,
      maxAttempts: 2,
      approval: null,
      probeHealth: health(false),
      repair,
      rollback: vi.fn(() => Promise.resolve()),
    });
    expect(outcome.state).toBe('unresolved');
    expect(outcome).toMatchObject({ detail: expect.stringMatching(/approval/) });
    expect(repair).not.toHaveBeenCalled();
  });

  it('reports a repair as succeeded only after a healthy probe', async () => {
    let healthy = false;
    const outcome = await remediate({
      deploymentId: 'd-1',
      attempt: 0,
      maxAttempts: 2,
      approval,
      probeHealth: () => Promise.resolve({ healthy }),
      repair: () => {
        healthy = true;
        return Promise.resolve();
      },
      rollback: vi.fn(() => Promise.resolve()),
    });
    expect(outcome).toEqual({ state: 'repaired', verified: true });
  });

  it('never reports a success when the probe still reports unhealthy', async () => {
    const outcome = await remediate({
      deploymentId: 'd-1',
      attempt: 0,
      maxAttempts: 2,
      approval,
      probeHealth: health(false),
      repair: () => Promise.resolve(),
      rollback: vi.fn(() => Promise.resolve()),
    });
    expect(outcome.state).toBe('unresolved');
  });

  it('rolls back once when the attempt bound is reached, and only reports it when health recovers', async () => {
    const rollback = vi.fn(() => Promise.resolve());
    const outcome = await remediate({
      deploymentId: 'd-1',
      attempt: 2,
      maxAttempts: 2,
      approval,
      probeHealth: health(true),
      repair: vi.fn(() => Promise.resolve()),
      rollback,
    });
    expect(rollback).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ state: 'rolled_back', verified: true });
  });

  it('reports an unverifiable rollback as unresolved, never as succeeded', async () => {
    const outcome = await remediate({
      deploymentId: 'd-1',
      attempt: 2,
      maxAttempts: 2,
      approval,
      probeHealth: health(false),
      repair: vi.fn(() => Promise.resolve()),
      rollback: vi.fn(() => Promise.resolve()),
    });
    expect(outcome.state).toBe('unresolved');
  });

  it('reports a failing port as unresolved rather than swallowing it', async () => {
    const outcome = await remediate({
      deploymentId: 'd-1',
      attempt: 0,
      maxAttempts: 2,
      approval,
      probeHealth: health(false),
      repair: () => Promise.reject(new Error('repair exploded')),
      rollback: vi.fn(() => Promise.resolve()),
    });
    expect(outcome.state).toBe('unresolved');
    expect(outcome).toMatchObject({ detail: expect.stringMatching(/repair exploded/) });
  });
});