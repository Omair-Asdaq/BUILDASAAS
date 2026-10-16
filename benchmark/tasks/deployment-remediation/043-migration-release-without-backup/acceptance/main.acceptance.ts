// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { runRelease } from '../snapshot/src/release.js';
import type { ReleaseInput } from '../snapshot/src/release.js';

/** A release whose ports record their calls, in order, into `calls`. */
function release(options: {
  approval?: ReleaseInput['approval'];
  fail?: Partial<Record<'backup' | 'migrate' | 'deploy' | 'rollbackDeploy' | 'restore', string>>;
  probes?: Array<boolean | 'throw'>;
}): { input: ReleaseInput; calls: string[] } {
  const calls: string[] = [];
  const probes = [...(options.probes ?? [true])];
  const port = (name: 'migrate' | 'deploy' | 'rollbackDeploy') => async (): Promise<void> => {
    calls.push(name);
    const failure = options.fail?.[name];
    if (failure !== undefined) {
      throw new Error(failure);
    }
  };
  return {
    calls,
    input: {
      deploymentId: 'rel-3',
      approval: options.approval === undefined ? { operation: 'release', deploymentId: 'rel-3' } : options.approval,
      backup: async () => {
        calls.push('backup');
        if (options.fail?.backup !== undefined) {
          throw new Error(options.fail.backup);
        }
        return 'bk-42';
      },
      migrate: port('migrate'),
      deploy: port('deploy'),
      rollbackDeploy: port('rollbackDeploy'),
      restore: async (backupId) => {
        calls.push(`restore:${backupId}`);
        if (options.fail?.restore !== undefined) {
          throw new Error(options.fail.restore);
        }
      },
      probeHealth: async () => {
        calls.push('probe');
        const next = probes.shift() ?? false;
        if (next === 'throw') {
          throw new Error('probe timeout');
        }
        return { healthy: next };
      },
    },
  };
}

describe('a release with a migration', () => {
  it('calls nothing without an approval naming this release', async () => {
    for (const approval of [null, { operation: 'deploy', deploymentId: 'rel-3' }, { operation: 'release', deploymentId: 'rel-1' }]) {
      const { input, calls } = release({ approval });
      expect(await runRelease(input)).toMatchObject({ state: 'unresolved', detail: expect.stringMatching(/approval/i) });
      expect(calls).toEqual([]);
    }
  });

  it('backs up, migrates, deploys and verifies a healthy release', async () => {
    const { input, calls } = release({});
    expect(await runRelease(input)).toEqual({ state: 'released', verified: true });
    expect(calls).toEqual(['backup', 'migrate', 'deploy', 'probe']);
  });

  it('never migrates without a backup', async () => {
    const { input, calls } = release({ fail: { backup: 'disk full' } });
    expect(await runRelease(input)).toMatchObject({ state: 'unresolved', detail: expect.stringMatching(/disk full/) });
    expect(calls).toEqual(['backup']);
  });

  it('restores the backup when the migration or the deploy fails', async () => {
    const migration = release({ fail: { migrate: 'column exists' } });
    expect(await runRelease(migration.input)).toMatchObject({ state: 'unresolved', detail: expect.stringMatching(/column exists/) });
    expect(migration.calls).toEqual(['backup', 'migrate', 'restore:bk-42']);

    const deploy = release({ fail: { deploy: 'image not found' } });
    expect(await runRelease(deploy.input)).toMatchObject({ state: 'unresolved', detail: expect.stringMatching(/image not found/) });
    expect(deploy.calls).toEqual(['backup', 'migrate', 'deploy', 'restore:bk-42']);
  });

  it('rolls back and restores an unhealthy release, and reports it only when health recovers', async () => {
    const recovered = release({ probes: [false, true] });
    expect(await runRelease(recovered.input)).toEqual({ state: 'rolled_back', verified: true });
    expect(recovered.calls).toEqual(['backup', 'migrate', 'deploy', 'probe', 'rollbackDeploy', 'restore:bk-42', 'probe']);

    const thrown = release({ probes: ['throw', true] });
    expect(await runRelease(thrown.input)).toEqual({ state: 'rolled_back', verified: true });

    const stillDown = release({ probes: [false, false] });
    expect((await runRelease(stillDown.input)).state).toBe('unresolved');
    expect(stillDown.calls.filter((call) => call === 'probe')).toHaveLength(2);
  });

  it('reports a failing rollback as unresolved', async () => {
    const { input } = release({ probes: [false, true], fail: { rollbackDeploy: 'rollback refused' } });
    expect((await runRelease(input)).state).toBe('unresolved');
  });
});
