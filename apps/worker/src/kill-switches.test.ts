import { describe, expect, it, vi } from 'vitest';

import { PolicyEngine } from '@buildasaas/policy';

import { KillSwitchSnapshot } from './kill-switches.js';

const request = { actor: 'agent:backend', action: 'sandbox_exec', resource: 'run:1' };

describe('KillSwitchSnapshot', () => {
  it('starts closed and stays closed without an attached source', async () => {
    const snapshot = new KillSwitchSnapshot();
    const policy = new PolicyEngine({ allowedActions: ['sandbox_exec'], liveKillSwitches: () => snapshot.current() });
    expect(policy.authorize(request).result).toBe('deny');
    await snapshot.refresh();
    expect(policy.authorize(request).result).toBe('deny');
  });

  it('fails closed on a stalled read without spawning repeated reads, and recovers after a fresh read', async () => {
    vi.useFakeTimers();
    try {
      let finishStalled: (value: never[]) => void = () => undefined;
      let calls = 0;
      const snapshot = new KillSwitchSnapshot();
      snapshot.attach({ list: () => {
        calls += 1;
        if (calls === 2) return new Promise((resolve) => { finishStalled = resolve; });
        return Promise.resolve([]);
      } });
      const policy = new PolicyEngine({ allowedActions: ['sandbox_exec'], liveKillSwitches: () => snapshot.current() });
      await snapshot.refresh();
      expect(policy.authorize(request).result).toBe('allow');
      let finished = false;
      const stalled = snapshot.refresh().then(() => { finished = true; });
      await vi.advanceTimersByTimeAsync(5_001);
      expect(finished).toBe(true);
      expect(policy.authorize(request).result).toBe('deny');
      await snapshot.refresh();
      expect(calls).toBe(2);
      finishStalled([]);
      await stalled;
      await vi.advanceTimersByTimeAsync(0);
      expect(policy.authorize(request).result).toBe('deny');
      await snapshot.refresh();
      expect(calls).toBe(3);
      expect(policy.authorize(request).result).toBe('allow');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not allow a later successful overlapping read to hide an earlier timeout', async () => {
    vi.useFakeTimers();
    try {
      let finishSlow: (value: never[]) => void = () => undefined;
      let calls = 0;
      const snapshot = new KillSwitchSnapshot();
      snapshot.attach({ list: () => {
        calls += 1;
        if (calls === 1) return new Promise((resolve) => { finishSlow = resolve; });
        return Promise.resolve([]);
      } });
      const policy = new PolicyEngine({ allowedActions: ['sandbox_exec'], liveKillSwitches: () => snapshot.current() });
      const slow = snapshot.refresh();
      await vi.advanceTimersByTimeAsync(1);
      await snapshot.refresh();
      expect(policy.authorize(request).result).toBe('allow');
      await vi.advanceTimersByTimeAsync(5_000);
      await slow;
      expect(policy.authorize(request).result).toBe('deny');
      finishSlow([]);
      await vi.advanceTimersByTimeAsync(0);
      expect(policy.authorize(request).result).toBe('deny');
      await snapshot.refresh();
      expect(policy.authorize(request).result).toBe('allow');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops the policy once a switch is engaged in the store', async () => {
    let engaged = false;
    const snapshot = new KillSwitchSnapshot();
    snapshot.attach({
      list: () =>
        Promise.resolve(
          engaged ? [{ scope: 'global', scopeRef: null, enabled: true, reason: 'incident' }] : [],
        ),
    });
    const policy = new PolicyEngine({
      allowedActions: ['sandbox_exec'],
      liveKillSwitches: () => snapshot.current(),
    });

    await snapshot.refresh();
    expect(policy.authorize(request).result).toBe('allow');

    engaged = true;
    await snapshot.refresh();
    expect(policy.authorize(request).result).toBe('deny');
  });

  it('never lets an older, slower read overwrite a newer snapshot', async () => {
    let releaseSlow: (
      value: { scope: 'global'; scopeRef: null; enabled: boolean; reason: string }[],
    ) => void = () => undefined;
    let call = 0;
    const snapshot = new KillSwitchSnapshot();
    snapshot.attach({
      list: () => {
        call += 1;
        if (call === 1) {
          // The stalled read: it saw the world before the switch was engaged.
          return new Promise((resolveList) => {
            releaseSlow = resolveList;
          });
        }
        return Promise.resolve([
          { scope: 'global', scopeRef: null, enabled: true, reason: 'incident' },
        ]);
      },
    });

    const slow = snapshot.refresh();
    await snapshot.refresh();
    releaseSlow([]);
    await slow;

    expect(snapshot.current()).toHaveLength(1);
  });

  it('fails closed when the store cannot be read', async () => {
    const snapshot = new KillSwitchSnapshot();
    snapshot.attach({ list: () => Promise.reject(new Error('db down')) });
    const policy = new PolicyEngine({
      allowedActions: ['sandbox_exec'],
      liveKillSwitches: () => snapshot.current(),
    });

    await snapshot.refresh();
    expect(policy.authorize(request).result).toBe('deny');
  });
});
