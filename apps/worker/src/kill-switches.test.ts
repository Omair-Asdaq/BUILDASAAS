import { describe, expect, it } from 'vitest';

import { PolicyEngine } from '@buildasaas/policy';

import { KillSwitchSnapshot } from './kill-switches.js';

const request = { actor: 'agent:backend', action: 'sandbox_exec', resource: 'run:1' };

describe('KillSwitchSnapshot', () => {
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
