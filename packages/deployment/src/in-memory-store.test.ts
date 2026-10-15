import { describe, expect, it } from 'vitest';

import { InMemoryDeploymentStore } from './in-memory-store.js';
import type { DeploymentRecord } from './types.js';

const AT = '2026-01-01T00:00:00.000Z';

function record(overrides: Partial<DeploymentRecord> = {}): DeploymentRecord {
  return {
    deploymentId: 'dep-1',
    runId: null,
    target: { projectId: 'proj-1', environment: 'staging', service: 'web' },
    release: {
      releaseId: 'rel-1',
      artifactId: 'art-1',
      digest: 'a'.repeat(64),
      source: 'alpine:3',
      verification: { passed: true, reference: 'build-1' },
    },
    strategy: null,
    rollbackOf: null,
    mechanism: null,
    state: 'deploying',
    reason: null,
    provider: 'simulated',
    providerDeploymentId: null,
    findings: [],
    verification: null,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

const key = {
  projectId: 'proj-1',
  environment: 'staging' as const,
  service: 'web',
  releaseId: 'rel-1',
  digest: 'a'.repeat(64),
};

describe('InMemoryDeploymentStore — the in-flight identity invariant', () => {
  it('rejects a duplicate in-flight record for the same identity', async () => {
    const store = new InMemoryDeploymentStore();
    await store.create(record({ deploymentId: 'dep-1', state: 'deploying' }));

    // Same identity, a second in-flight record: the same constraint the Postgres index enforces.
    await expect(store.create(record({ deploymentId: 'dep-2', state: 'requested' }))).rejects.toThrow(
      /already in flight/,
    );
    expect(store.all()).toHaveLength(1);
  });

  it('allows a new record for the same identity once the previous one has settled', async () => {
    const store = new InMemoryDeploymentStore();
    await store.create(record({ deploymentId: 'dep-1', state: 'failed' }));

    // Not in-flight, so it does not occupy the identity.
    await expect(store.create(record({ deploymentId: 'dep-2', state: 'requested' }))).resolves.toBeUndefined();
    expect(store.all()).toHaveLength(2);
  });
});

describe('InMemoryDeploymentStore — findByKey ties', () => {
  it('returns the most recently written record when createdAt ties', async () => {
    // A fixed clock makes every createdAt identical; only the monotonic sequence can break the tie.
    const store = new InMemoryDeploymentStore(() => Date.parse(AT));
    await store.create(record({ deploymentId: 'older', state: 'failed' }));
    await store.create(record({ deploymentId: 'newer', state: 'failed' }));

    expect((await store.findByKey(key))?.deploymentId).toBe('newer');
  });
});

describe('InMemoryDeploymentStore — deep copies', () => {
  it('does not let a caller mutate the stored record through a returned one', async () => {
    const store = new InMemoryDeploymentStore();
    await store.create(record());

    const got = await store.get('dep-1');
    if (got === null) {
      throw new Error('expected the record to exist');
    }
    got.target.projectId = 'mutated';
    got.release.source = 'mutated';

    const again = await store.get('dep-1');
    expect(again?.target.projectId).toBe('proj-1');
    expect(again?.release.source).toBe('alpine:3');
  });
});

describe('InMemoryDeploymentStore — resolve', () => {
  it('returns false when the record is already in the target state', async () => {
    const store = new InMemoryDeploymentStore();
    await store.create(record({ state: 'unresolved' }));

    // `unresolved` is not settled, so re-asserting it must still be a no-op: otherwise every sweep
    // re-writes the record and re-fires any `onResolved` callback.
    expect(await store.resolve('dep-1', 'unresolved', 'still unknown')).toBe(false);
    expect(await store.resolve('dep-1', 'succeeded', 'settled now')).toBe(true);
  });

  it('refuses to overwrite a settled record', async () => {
    const store = new InMemoryDeploymentStore();
    await store.create(record({ state: 'failed' }));
    expect(await store.resolve('dep-1', 'succeeded', 'late evidence')).toBe(false);
  });
});
