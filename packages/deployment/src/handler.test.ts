import { PolicyEngine } from '@buildasaas/policy';
import { InMemoryEventSink, StageOutcome } from '@buildasaas/runtime';
import type { StageContext } from '@buildasaas/runtime';
import { describe, expect, it } from 'vitest';

import { createDeploymentHandler } from './handler.js';
import type { DeploymentApprovalHandoff } from './handler.js';
import { InMemoryDeploymentStore } from './in-memory-store.js';
import type { DeploymentServiceDeps } from './service.js';
import { SimulatedDeploymentProvider } from './simulated-provider.js';

type Outcome = 'approved' | 'denied' | 'edited' | 'escalated';

/** A human-only policy: every deploy needs an approval, which the handoff below supplies (or not). */
function setup(decision: Outcome) {
  const approval = { approved: false };
  const raised: string[][] = [];
  const deps: DeploymentServiceDeps = {
    provider: new SimulatedDeploymentProvider(),
    policy: new PolicyEngine({ allowedActions: ['deploy'], breakers: { humanOnly: true } }),
    store: new InMemoryDeploymentStore(),
    events: new InMemoryEventSink(),
    environments: () => Promise.resolve(['staging']),
    resolveProvenance: (id) => Promise.resolve(id === 'prov-1' ? 'trusted' : null),
    approvals: () =>
      Promise.resolve({ approved: approval.approved, by: approval.approved ? 'ops' : null }),
  };
  const approvals: DeploymentApprovalHandoff = {
    raise: (input) => {
      raised.push(input.operations);
      // The operator's decision lands in the approval store the service reads.
      approval.approved = decision === 'approved';
      return Promise.resolve({ record: { outcome: decision } });
    },
  };
  const handler = createDeploymentHandler(deps, {
    actor: 'agent:devops',
    provenanceId: 'prov-1',
    approvals,
  });
  return { handler, raised };
}

const context: StageContext = {
  runId: 'run-approve',
  stageKey: 'deploy',
  params: {
    environment: 'staging',
    projectId: 'proj-1',
    service: 'api',
    release: {
      releaseId: 'rel-1',
      artifactId: 'art-1',
      digest: 'a'.repeat(64),
      source: `registry/api@sha256:${'a'.repeat(64)}`,
      verification: { passed: true, reference: 'build-1' },
    },
  },
  span: { setAttribute: () => undefined } as unknown as StageContext['span'],
};

describe('deployment stage approvals', () => {
  it('raises the exact operation the service checks, and resumes the deployment once approved', async () => {
    const { handler, raised } = setup('approved');

    const result = await handler.run(context);

    expect(raised).toEqual([['deploy api to staging']]);
    expect(result.detail).toMatch(/succeeded/);
  });

  it('fails the stage when an operator denies it', async () => {
    const { handler } = setup('denied');
    const error = await handler.run(context).catch((caught: unknown) => caught);
    expect((error as StageOutcome).outcome).toBe('failed');
  });

  it('leaves the stage unresolved when nobody decides in time', async () => {
    const { handler } = setup('escalated');
    const error = await handler.run(context).catch((caught: unknown) => caught);
    expect((error as StageOutcome).outcome).toBe('unresolved');
  });
});
