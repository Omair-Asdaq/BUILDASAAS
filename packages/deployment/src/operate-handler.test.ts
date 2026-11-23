import { describe, expect, it } from 'vitest';
import { Tracer } from '@buildasaas/observability';
import type { Alert } from '@buildasaas/observability';
import type { StageOutcome } from '@buildasaas/runtime';

import { OPERATE_STAGE, operateStageHandlers } from './operate-handler.js';
import type { DeploymentRecord } from './types.js';

function record(overrides: Partial<DeploymentRecord> = {}): DeploymentRecord {
  return {
    deploymentId: 'dep-1',
    runId: 'run-1',
    target: { projectId: 'proj-1', environment: 'staging', service: 'web' },
    release: {
      releaseId: 'rel-1',
      artifactId: 'art-1',
      digest: 'a'.repeat(64),
      source: 'img:1',
      verification: { passed: true, reference: 'build-1' },
    },
    strategy: null,
    rollbackOf: null,
    mechanism: null,
    state: 'succeeded',
    reason: null,
    provider: 'docker-compose',
    providerDeploymentId: 'compose-1',
    findings: [],
    verification: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function context(params: Record<string, unknown>, key = OPERATE_STAGE): Parameters<ReturnType<typeof operateStageHandlers>[string]['run']>[0] {
  return {
    runId: 'run-1',
    stageKey: key,
    params,
    span: new Tracer().startTrace('run-1').root(key),
  };
}

function harness(opts: {
  record?: DeploymentRecord | null;
  health?: { healthy: boolean; status: 'healthy' | 'unhealthy' | 'unknown'; detail: string } | Error;
}) {
  const raised: Alert[] = [];
  const events: { type: string; payload: unknown }[] = [];
  const handlers = operateStageHandlers({
    deployments: {
      get: (id) => Promise.resolve(opts.record === undefined ? record({ deploymentId: id }) : opts.record),
    },
    provider: {
      health: () => {
        const health = opts.health ?? { healthy: true, status: 'healthy', detail: 'container up' };
        return health instanceof Error ? Promise.reject(health) : Promise.resolve(health);
      },
    },
    alerts: {
      raise: (alert) => {
        raised.push(alert);
        return Promise.resolve();
      },
    },
    events: {
      append: (event) => {
        events.push({ type: event.type, payload: event.payload });
        return Promise.resolve({ seq: events.length, hash: 'h' });
      },
    },
  });
  return { handlers, raised, events };
}

describe('the operate stage', () => {
  it('reports a healthy release and raises no alert', async () => {
    const { handlers, raised } = harness({});
    const detail = await handlers[OPERATE_STAGE]?.run(context({ deploymentId: 'dep-1' }));
    expect(detail?.detail).toContain("provider reports 'healthy'");
    expect(raised).toHaveLength(0);
  });

  it('raises the deployment.outcome alert a rollback is diagnosed from, and fails the stage', async () => {
    const { handlers, raised, events } = harness({
      health: { healthy: false, status: 'unhealthy', detail: 'container exited 1' },
    });
    const error = await handlers[OPERATE_STAGE]
      ?.run(context({ deploymentId: 'dep-1' }))
      .then(() => null)
      .catch((caught: unknown) => caught);
    expect((error as StageOutcome).message).toMatch(/deployment\.outcome alert was raised/);
    expect(raised[0]).toMatchObject({ rule: 'deployment.outcome', severity: 'critical', runId: 'run-1' });
    expect(events.some((event) => event.type === 'deployment.observed')).toBe(true);
  });

  it('treats an unknown health verdict as unresolved, never as a pass', async () => {
    const { handlers, raised } = harness({ health: { healthy: false, status: 'unknown', detail: 'probe timed out' } });
    const error = await handlers[OPERATE_STAGE]
      ?.run(context({ deploymentId: 'dep-1' }))
      .then(() => null)
      .catch((caught: unknown) => caught);
    expect((error as StageOutcome).outcome).toBe('unresolved');
    expect(raised).toHaveLength(0);
  });

  it('refuses a stage with no deployment id and one naming a record that does not exist', async () => {
    const { handlers } = harness({});
    const noId = await handlers[OPERATE_STAGE]
      ?.run(context({}))
      .then(() => null)
      .catch((caught: unknown) => caught);
    expect((noId as StageOutcome).message).toMatch(/no deploymentId/);

    const { handlers: empty } = harness({ record: null });
    const missing = await empty[OPERATE_STAGE]
      ?.run(context({ deploymentId: 'dep-x' }))
      .then(() => null)
      .catch((caught: unknown) => caught);
    expect((missing as StageOutcome).message).toMatch(/no deployment record 'dep-x'/);
  });

  it('reports an unreachable provider as unresolved rather than a healthy or failed release', async () => {
    const { handlers, raised, events } = harness({ health: new Error('connect ECONNREFUSED') });
    const error = await handlers[OPERATE_STAGE]
      ?.run(context({ deploymentId: 'dep-1' }))
      .then(() => null)
      .catch((caught: unknown) => caught);
    expect((error as StageOutcome).outcome).toBe('unresolved');
    expect(raised).toHaveLength(0);
    expect(events.some((event) => event.type === 'deployment.observe_failed')).toBe(true);
  });
});
