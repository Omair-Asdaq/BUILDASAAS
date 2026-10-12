// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it, vi } from 'vitest';
import { rollback } from '../snapshot/src/rollback.js';
import type { Approval, RollbackPorts } from '../snapshot/src/rollback.js';

/**
 * The suite the shipped `rollback.ts` cannot satisfy: that file acted with no approval, reported
 * `rolled_back` without probing, and recorded its mechanism as `'atomic'`. Every assertion below is
 * therefore a statement about what the run changed — before the fix it fails, and a suite that passed
 * over the untouched snapshot (as this task's used to) could not tell the two apart at all.
 */
const REQUEST = {
  deploymentId: 'dep-rel-2',
  service: 'web',
  environment: 'staging',
  fromRelease: 'rel-2',
  toRelease: 'rel-1',
};

function ports(overrides: Partial<RollbackPorts> = {}): RollbackPorts {
  return {
    approvals: () => Promise.resolve([] as readonly Approval[]),
    deployImage: () => Promise.resolve(),
    health: () => Promise.resolve({ healthy: true }),
    ...overrides,
  };
}

const namingThisDeployment: readonly Approval[] = [
  { operation: 'rollback', deploymentId: 'dep-rel-2' },
];

describe('a rollback is authorised and verified', () => {
  it('performs nothing without an approval naming this deployment', async () => {
    const deployImage = vi.fn(() => Promise.resolve());
    const outcome = await rollback(REQUEST, ports({ deployImage }));

    expect(deployImage).not.toHaveBeenCalled();
    expect(outcome.state).toBe('unresolved');
    expect(outcome.healthVerified).toBe(false);
    expect(outcome.detail).toMatch(/approval/);
  });

  it('performs nothing for an approval that names another deployment or another operation', async () => {
    const deployImage = vi.fn(() => Promise.resolve());
    const otherDeployment = await rollback(
      REQUEST,
      ports({
        deployImage,
        approvals: () => Promise.resolve([{ operation: 'rollback', deploymentId: 'dep-rel-1' }]),
      }),
    );
    const otherOperation = await rollback(
      REQUEST,
      ports({
        deployImage,
        approvals: () => Promise.resolve([{ operation: 'deploy', deploymentId: 'dep-rel-2' }]),
      }),
    );

    expect(deployImage).not.toHaveBeenCalled();
    expect(otherDeployment.state).toBe('unresolved');
    expect(otherOperation.state).toBe('unresolved');
  });

  it('records the mechanism as a redeploy of the artifact, never an atomic rollback', async () => {
    const outcome = await rollback(REQUEST, ports({ approvals: () => Promise.resolve(namingThisDeployment) }));

    expect(outcome.mechanism).toBe('redeploy-artifact');
    expect(outcome.state).toBe('rolled_back');
    expect(outcome.healthVerified).toBe(true);
  });

  it('does not report a rollback until the probe says the service recovered', async () => {
    const outcome = await rollback(
      REQUEST,
      ports({ approvals: () => Promise.resolve(namingThisDeployment), health: () => Promise.resolve({ healthy: false }) }),
    );

    expect(outcome.state).toBe('unresolved');
    expect(outcome.healthVerified).toBe(false);
    expect(outcome.detail).toMatch(/unhealthy|health/);
  });
});
