import { InMemoryDeploymentStore, SimulatedDeploymentProvider } from '@buildasaas/deployment';
import type { DeploymentRecord } from '@buildasaas/deployment';
import { InMemoryEventSink } from '@buildasaas/runtime';
import { describe, expect, it } from 'vitest';

import { runDeploymentReconciliation } from './deployment-reconcile-job.js';

const AT = Date.parse('2026-01-01T00:00:00.000Z');

function record(): DeploymentRecord {
  return {
    deploymentId: 'dep-abandoned',
    runId: 'run-dep',
    target: { projectId: 'proj-1', environment: 'staging', service: 'api' },
    release: {
      releaseId: 'rel-1',
      artifactId: 'art-1',
      digest: 'a'.repeat(64),
      source: 'b'.repeat(40),
      verification: { passed: true, reference: 'verify-1' },
    },
    strategy: null,
    rollbackOf: null,
    mechanism: null,
    state: 'preparing',
    reason: null,
    provider: 'simulated',
    providerDeploymentId: null,
    findings: [],
    verification: null,
    createdAt: new Date(AT).toISOString(),
    updatedAt: new Date(AT).toISOString(),
  };
}

/**
 * The deployment half of the worker's named jobs. It must resolve *state* and record it, never
 * re-deploy: the job exists so a deployment that died mid-flight stops being invisible.
 */
describe('deployment reconciliation job', () => {
  it('resolves an abandoned deployment and appends the verdict to the event log', async () => {
    // The record was written at AT; the sweep runs a minute later, which is what makes it stale.
    const store = new InMemoryDeploymentStore(() => AT + 60_000);
    await store.create(record());
    const events = new InMemoryEventSink();

    const report = await runDeploymentReconciliation({
      deployments: store,
      provider: new SimulatedDeploymentProvider(),
      eventLog: events,
      staleAfterMs: 0,
      now: () => AT + 60_000,
    });

    expect(report.resolved).toHaveLength(1);
    // A record that never left this side certainly did not deploy anything.
    expect(report.resolved[0]?.resolvedState).toBe('failed');
    expect(events.types()).toEqual(['deployment.reconciled']);
  });
});
