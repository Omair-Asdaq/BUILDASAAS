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
