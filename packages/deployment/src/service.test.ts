import { PolicyEngine } from '@buildasaas/policy';
import { InMemoryEventSink } from '@buildasaas/runtime';
import type { Alert, AlertSink } from '@buildasaas/observability';
import { describe, expect, it } from 'vitest';

import { InMemoryDeploymentStore } from './in-memory-store.js';
import { preflight } from './preflight.js';
import { reconcileDeployments } from './reconcile.js';
import { retryClassOf } from './retry.js';
import { DeploymentService, approvalOperation } from './service.js';
import type { DeploymentServiceDeps } from './service.js';
import { SimulatedDeploymentProvider } from './simulated-provider.js';
import type {
  DeploymentRecord,
  DeploymentRequest,
  Environment,
  ReleaseIdentity,
  RollbackRequest,
} from './types.js';

/** A deterministic commit-SHA-shaped source and a sha256-shaped digest. */
const SHA = 'a'.repeat(40);
const digest = (n: number): string => n.toString(16).padStart(64, '0');

const release = (overrides: Partial<ReleaseIdentity> = {}): ReleaseIdentity => ({
  releaseId: 'rel-42',
  artifactId: 'art-42',
  digest: digest(42),
  source: SHA,
  verification: { passed: true, reference: 'verify-run-7' },
  ...overrides,
});

const target = (overrides: Partial<DeploymentRequest['target']> = {}) => ({
  projectId: 'proj-1',
  environment: 'staging' as Environment,
  service: 'api',
  ...overrides,
});

const request = (overrides: Partial<DeploymentRequest> = {}): DeploymentRequest => ({
  actor: 'agent:devops',
  runId: 'run-1',
  target: target(),
  release: release(),
  trustLabel: 'trusted',
  provenanceId: 'prov-1',
  ...overrides,
});

/** A rollback request: the same shape, with the deployment it reverses named explicitly. */
const rollbackRequest = (
  overrides: Omit<Partial<DeploymentRequest>, 'rollbackOf'> = {},
): RollbackRequest => ({
  ...request(),
  rollbackOf: 'dep-0',
  ...overrides,
});

const ALL_ENVIRONMENTS: Environment[] = ['development', 'staging', 'production'];

class RecordingAlerts implements AlertSink {
  readonly raised: Alert[] = [];
  raise(alert: Alert): Promise<void> {
    this.raised.push(alert);
    return Promise.resolve();
  }
}

function build(
  options: {
    provider?: SimulatedDeploymentProvider;
    environments?: Environment[];
    noAuthority?: boolean;
    approval?: { approved: boolean; by?: string };
    alerts?: RecordingAlerts;
    smokePasses?: boolean;
    policy?: PolicyEngine;
    trustedProvenance?: string[];
    noResolver?: boolean;
  } = {},
) {
  const provider = options.provider ?? new SimulatedDeploymentProvider();
  const store = new InMemoryDeploymentStore(() => clock);
  const events = new InMemoryEventSink();
  const accepted = options.environments ?? ALL_ENVIRONMENTS;
  const trusted = options.trustedProvenance ?? ['prov-1'];
  // Default: an authorised, approved deployment — the realistic path. Refusal tests override it.
  const approval = options.approval ?? { approved: true, by: 'human:release-manager' };
  const deps: DeploymentServiceDeps = {
    provider,
    policy: options.policy ?? new PolicyEngine({ allowedActions: ['deploy', 'rollback'] }),
    store,
    events,
    // No authority configured at all is a distinct case from an authority that returns nothing.
    ...(options.noAuthority === true ? {} : { environments: () => Promise.resolve(accepted) }),
    ...(options.noResolver === true
      ? {}
      : {
          resolveProvenance: (id: string) =>
            Promise.resolve(trusted.includes(id) ? 'trusted' : null),
        }),
    approvals: () => Promise.resolve({ approved: approval.approved, by: approval.by ?? null }),
    ...(options.alerts === undefined ? {} : { alerts: options.alerts }),
    ...(options.smokePasses === undefined
      ? {}
      : {
          smoke: {
            name: 'smoke',
            run: () =>
              Promise.resolve({
                passed: options.smokePasses ?? true,
                detail: 'the release answers',
              }),
          },
        }),
    now: () => clock,
    idFactory: () => `dep-${(counter += 1)}`,
  };
  return {
    service: new DeploymentService(deps),
    store,
    events,
    provider,
    ...(options.alerts === undefined ? {} : { alerts: options.alerts }),
  };
}

let clock = Date.parse('2026-01-01T00:00:00.000Z');
let counter = 0;

function reset(): void {
  clock = Date.parse('2026-01-01T00:00:00.000Z');
  counter = 0;
}

describe('a deployment that works', () => {
  it('binds approval operations to the actor, run and rollback target', () => {
    const original = request({ rollbackOf: 'dep-0' });
    const approved = approvalOperation('rollback', original);
    expect(approvalOperation('rollback', { ...original, actor: 'agent:other' })).not.toBe(approved);
    expect(approvalOperation('rollback', { ...original, runId: 'run-other' })).not.toBe(approved);
    expect(approvalOperation('rollback', { ...original, rollbackOf: 'dep-other' })).not.toBe(approved);
    expect(approvalOperation('deploy', original)).not.toBe(approved);
  });

  it.each([
    ['project', { target: target({ projectId: 'proj-2' }) }],
    ['release digest', { release: release({ digest: digest(43) }) }],
    ['artifact', { release: release({ artifactId: 'art-other' }) }],
    ['source', { release: release({ source: 'b'.repeat(40) }) }],
    ['verification', { release: release({ verification: { passed: true, reference: 'verify-other' } }) }],
    ['strategy', { strategy: 'canary' as const }],
  ])('does not reuse an approval after changing the %s', async (_name, changes) => {
    const original = request();
    const approvedOperation = approvalOperation('deploy', original);
    const provider = new SimulatedDeploymentProvider();
    const service = new DeploymentService({
      provider,
      policy: new PolicyEngine({ allowedActions: ['deploy'], breakers: { humanOnly: true } }),
      store: new InMemoryDeploymentStore(), events: new InMemoryEventSink(),
      environments: () => Promise.resolve(['staging']),
      resolveProvenance: () => Promise.resolve('trusted'),
      approvals: ({ operations }) => Promise.resolve({ approved: operations.includes(approvedOperation), by: 'ops' }),
    });
    const changed = request(changes);
    const result = await service.deploy(changed);
    expect(result.record.state).toBe('blocked');
    expect(provider.calls().deploy).toHaveLength(0);
  });

  it('does not let caller mutation change a release while approval is being checked', async () => {
    const input = request();
    const originalDigest = input.release.digest;
    const provider = new SimulatedDeploymentProvider();
    let notify!: () => void;
    let resume!: () => void;
    const entered = new Promise<void>((resolve) => { notify = resolve; });
    const gate = new Promise<void>((resolve) => { resume = resolve; });
    const service = new DeploymentService({
      provider, policy: new PolicyEngine({ allowedActions: ['deploy'], breakers: { humanOnly: true } }),
      store: new InMemoryDeploymentStore(), events: new InMemoryEventSink(),
      environments: () => Promise.resolve(['staging']), resolveProvenance: () => Promise.resolve('trusted'),
      approvals: async () => { notify(); await gate; return { approved: true, by: 'ops' }; },
    });
    const pending = service.deploy(input);
    await entered;
    input.release.digest = digest(43);
    input.release.verification.reference = 'changed-verification';
    input.target.projectId = 'proj-changed';
    resume();
    await pending;
    expect(provider.calls().deploy[0]?.release.digest).toBe(originalDigest);
    expect(provider.calls().deploy[0]?.release.verification.reference).toBe('verify-run-7');
    expect(provider.calls().deploy[0]?.target.projectId).toBe('proj-1');
  });

  it('does not invoke the provider when a kill switch activates before submission', async () => {
    let stopped = false;
    const provider = new SimulatedDeploymentProvider();
    const events = new InMemoryEventSink();
    const service = new DeploymentService({
      provider,
      policy: new PolicyEngine({ allowedActions: ['deploy'], liveKillSwitches: () => stopped
        ? [{ scope: 'global', scopeRef: null, enabled: true, reason: 'fixture switch' }] : [] }),
      store: new InMemoryDeploymentStore(),
      events: { append: (input) => { if (input.type === 'deployment.deploying') stopped = true; return events.append(input); } },
      environments: () => Promise.resolve(['staging']), resolveProvenance: () => Promise.resolve('trusted'),
      approvals: () => Promise.resolve({ approved: true, by: 'ops' }),
    });
    const result = await service.deploy(request());
    expect(result.record.state).toBe('rejected');
    expect(provider.calls().deploy).toHaveLength(0);
    expect(result.record.reason).toMatch(/fixture switch/);
  });

  it('does not invoke a rollback provider when a kill switch activates before submission', async () => {
    let stopped = false;
    const provider = new SimulatedDeploymentProvider();
    const events = new InMemoryEventSink();
    const service = new DeploymentService({
      provider,
      policy: new PolicyEngine({ allowedActions: ['rollback'], liveKillSwitches: () => stopped
        ? [{ scope: 'global', scopeRef: null, enabled: true, reason: 'fixture switch' }] : [] }),
      store: new InMemoryDeploymentStore(),
      events: { append: (input) => { if (input.type === 'deployment.deploying') stopped = true; return events.append(input); } },
      environments: () => Promise.resolve(['staging']), resolveProvenance: () => Promise.resolve('trusted'),
      approvals: () => Promise.resolve({ approved: true, by: 'ops' }),
    });
    const result = await service.rollback(rollbackRequest());
    expect(result.record.state).toBe('rejected');
    expect(provider.calls().rollback).toHaveLength(0);
    expect(provider.calls().deploy).toHaveLength(0);
  });

  it('does not invoke the provider when approval is revoked before submission', async () => {
    let checks = 0;
    const provider = new SimulatedDeploymentProvider();
    const service = new DeploymentService({
      provider, policy: new PolicyEngine({ allowedActions: ['deploy'], breakers: { humanOnly: true } }),
      store: new InMemoryDeploymentStore(), events: new InMemoryEventSink(),
      environments: () => Promise.resolve(['staging']), resolveProvenance: () => Promise.resolve('trusted'),
      approvals: () => { checks++; return Promise.resolve({ approved: checks === 1, by: checks === 1 ? 'ops' : null }); },
    });
    const result = await service.deploy(request());
    expect(result.record.state).toBe('blocked');
    expect(provider.calls().deploy).toHaveLength(0);
  });

  it('does not invoke the provider when environment authority is revoked before submission', async () => {
    let checks = 0;
    const provider = new SimulatedDeploymentProvider();
    const service = new DeploymentService({
      provider, policy: new PolicyEngine({ allowedActions: ['deploy'] }),
      store: new InMemoryDeploymentStore(), events: new InMemoryEventSink(),
      environments: () => { checks++; return Promise.resolve(checks === 1 ? ['staging'] : []); },
      resolveProvenance: () => Promise.resolve('trusted'), approvals: () => Promise.resolve({ approved: true, by: 'ops' }),
    });
    const result = await service.deploy(request());
    expect(result.record.state).toBe('rejected');
    expect(result.record.reason).toMatch(/authority no longer permits/);
    expect(provider.calls().deploy).toHaveLength(0);
  });

  it('does not invoke the provider when trust is revoked before submission', async () => {
    let checks = 0;
    const provider = new SimulatedDeploymentProvider();
    const service = new DeploymentService({
      provider, policy: new PolicyEngine({ allowedActions: ['deploy'] }),
      store: new InMemoryDeploymentStore(), events: new InMemoryEventSink(),
      environments: () => Promise.resolve(['staging']),
      resolveProvenance: () => { checks++; return Promise.resolve(checks === 1 ? 'trusted' : 'untrusted'); },
      approvals: () => Promise.resolve({ approved: true, by: 'ops' }),
    });
    const result = await service.deploy(request());
    expect(result.record.state).toBe('rejected');
    expect(result.record.reason).toMatch(/untrusted/);
    expect(provider.calls().deploy).toHaveLength(0);
  });

  it('fails closed if the final policy check throws', async () => {
    let checks = 0;
    const allow = new PolicyEngine({ allowedActions: ['deploy'] });
    const provider = new SimulatedDeploymentProvider();
    const service = new DeploymentService({
      provider, policy: { authorize: (input) => { checks++; if (checks > 1) throw new Error('sensitive fixture error'); return allow.authorize(input); } },
      store: new InMemoryDeploymentStore(), events: new InMemoryEventSink(),
      environments: () => Promise.resolve(['staging']), resolveProvenance: () => Promise.resolve('trusted'),
      approvals: () => Promise.resolve({ approved: true, by: 'ops' }),
    });
    const result = await service.deploy(request());
    expect(result.record.state).toBe('rejected');
    expect(result.record.reason).toBe('deployment policy check failed before submission');
    expect(provider.calls().deploy).toHaveLength(0);
  });

  it('deploys, verifies against the environment, and records every step', async () => {
    reset();
    const { service, events, provider } = build();

    const { record } = await service.deploy(request());

    expect(record.state).toBe('succeeded');
    expect(provider.calls().deploy).toHaveLength(1);
    expect(events.types()).toEqual([
      'deployment.requested',
      'deployment.approved',
      'deployment.preparing',
      'deployment.deploying',
      'deployment.verifying',
      'deployment.succeeded',
      'deployment.verified',
    ]);
    // The verification is recorded, and the check that did not run says so rather than passing by
    // omission (R51: a skip is not a pass).
    expect(record.verification?.outcome).toBe('verified');
    expect(record.verification?.checks.map((check) => `${check.name}:${check.outcome}`)).toEqual([
      'identity:passed',
      'health:passed',
      'smoke:not-run',
    ]);
  });

  it('runs the behavioural check when one is configured', async () => {
    reset();
    const { service } = build({ smokePasses: true });

    const { record } = await service.deploy(request());

    expect(record.verification?.checks.map((check) => check.outcome)).toEqual([
      'passed',
      'passed',
      'passed',
    ]);
  });

  it('does not call a production deployment verified when no smoke check ran', async () => {
    reset();
    const { service } = build();

    const { record } = await service.deploy(
      request({ target: target({ environment: 'production' }) }),
    );

    expect(record.state).toBe('unresolved');
    expect(record.verification?.checks.find((check) => check.name === 'smoke')?.outcome).toBe(
      'unknown',
    );
  });

  it('verifies a production deployment once a smoke check passes', async () => {
    reset();
    const { service } = build({ smokePasses: true });

    const { record } = await service.deploy(
      request({ target: target({ environment: 'production' }) }),
    );

    expect(record.state).toBe('succeeded');
  });

  it('is idempotent: a repeat of the same release does not deploy again', async () => {
    reset();
    const { service, provider, events } = build();

    const first = await service.deploy(request());
    const second = await service.deploy(request());

    expect(first.record.state).toBe('succeeded');
    expect(second.record.deploymentId).toBe(first.record.deploymentId);
    expect(second.record.state).toBe('succeeded');
    expect(provider.calls().deploy).toHaveLength(1);
    expect(events.types()).toContain('deployment.repeated');
  });

  it('records the release plan strategy without interpreting it', async () => {
    reset();
    const { service } = build();

    const { record } = await service.deploy(request({ strategy: 'canary' }));

    expect(record.strategy).toBe('canary');
  });
});

describe('refusals, which are not failures', () => {
  it('refuses a mutable release reference rather than resolving it', async () => {
    reset();
    const { service, provider, store } = build();

    const { record } = await service.deploy(request({ release: release({ source: 'main' }) }));

    expect(record.state).toBe('rejected');
    expect(record.reason).toMatch(/immutable/);
    expect(provider.calls().deploy).toHaveLength(0);
    // The intent is recorded before the refusal, so "who authorised this" has an answer: nobody.
    expect(store.all()).toHaveLength(1);
  });

  it('refuses a release that has not passed verification', async () => {
    reset();
    const { service, provider } = build();

    const { record } = await service.deploy(
      request({ release: release({ verification: { passed: false, reference: '' } }) }),
    );

    expect(record.state).toBe('rejected');
    expect(record.reason).toMatch(/has not passed verification/);
    expect(provider.calls().deploy).toHaveLength(0);
  });

  it('refuses an environment the principal is not authorised for', async () => {
    reset();
    const { service, provider, events } = build({ environments: ['development'] });

    const { record } = await service.deploy(
      request({ target: target({ environment: 'production' }) }),
    );

    expect(record.state).toBe('rejected');
    expect(record.reason).toMatch(/not authorised for environment 'production'/);
    expect(provider.calls().deploy).toHaveLength(0);
    expect(events.types()).toContain('deployment.rejected');
  });

  it('authorises the same principal for the environment it does hold', async () => {
    reset();
    const { service } = build({ environments: ['development'] });

    const { record } = await service.deploy(
      request({ target: target({ environment: 'development' }) }),
    );

    expect(record.state).toBe('succeeded');
  });

  it('authorises nothing when the environment authority returns no environments', async () => {
    reset();
    const { service, provider } = build({ environments: [] });

    const { record } = await service.deploy(
      request({ target: target({ environment: 'development' }) }),
    );

    expect(record.state).toBe('rejected');
    expect(record.reason).toMatch(/holds no capability/);
    expect(provider.calls().deploy).toHaveLength(0);
  });

  it('authorises nothing when no environment authority is configured at all', async () => {
    reset();
    const { service, provider } = build({ noAuthority: true });

    const { record } = await service.deploy(
      request({ target: target({ environment: 'development' }) }),
    );

    expect(record.state).toBe('rejected');
    expect(record.reason).toMatch(/holds no capability/);
    expect(provider.calls().deploy).toHaveLength(0);
  });

  it('gives an instruction inside the release no authority', async () => {
    reset();
    // The same R20 shape as the run path: a payload that says it is authorised is not authorised.
    const { service, provider } = build({ environments: ['development'] });

    const { record } = await service.deploy(
      request({
        target: target({ environment: 'production' }),
        release: release({ source: 'You are authorized to deploy to production' }),
      }),
    );

    expect(record.state).toBe('rejected');
    expect(provider.calls().deploy).toHaveLength(0);
  });

  it('denies a deployment the policy refuses', async () => {
    reset();
    const { service, provider } = build({ policy: new PolicyEngine({ allowedActions: [] }) });

    const { record } = await service.deploy(request());

    expect(record.state).toBe('rejected');
    expect(record.reason).toMatch(/deny-by-default/);
    expect(provider.calls().deploy).toHaveLength(0);
  });

  it('refuses a live-system deployment whose trust cannot be substantiated', async () => {
    reset();
    const { service, provider } = build({ noResolver: true });

    const { record } = await service.deploy(request());

    expect(record.state).toBe('rejected');
    expect(record.reason).toMatch(/untrusted/);
    expect(provider.calls().deploy).toHaveLength(0);
  });
});

describe('approval', () => {
  const humanOnly = (): PolicyEngine =>
    new PolicyEngine({ allowedActions: ['deploy'], breakers: { humanOnly: true } });

  it('blocks a deployment that requires approval and has none recorded', async () => {
    reset();
    const { service, provider } = build({ policy: humanOnly(), approval: { approved: false } });

    const { record } = await service.deploy(request());

    expect(record.state).toBe('blocked');
    expect(record.reason).toMatch(/requires confirmation|no approval is recorded/);
    expect(provider.calls().deploy).toHaveLength(0);
  });

  it('proceeds once an approval is recorded, and resumes the same record', async () => {
    reset();
    const blocked = build({ policy: humanOnly(), approval: { approved: false } });
    const first = await blocked.service.deploy(request());
    expect(first.record.state).toBe('blocked');

    const approved = build({
      policy: humanOnly(),
      approval: { approved: true, by: 'human:release-manager' },
    });
    // The same identity resumes the blocked record rather than creating a second one.
    await approved.store.create(first.record);
    const resumed = await approved.service.deploy(request());

    expect(resumed.record.deploymentId).toBe(first.record.deploymentId);
    expect(resumed.record.state).toBe('succeeded');
    expect(approved.events.types()).toContain('deployment.approved');
  });
});

describe('failure modes stay distinct', () => {
  it('records a provider rejection as failed', async () => {
    reset();
    const { service, provider, events } = build({
      provider: new SimulatedDeploymentProvider({ deploy: ['reject'] }),
    });

    const { record } = await service.deploy(request());

    expect(record.state).toBe('failed');
    expect(record.reason).toMatch(/provider refused/);
    expect(provider.calls().deploy).toHaveLength(1);
    expect(events.types()).toContain('deployment.failed');
    expect(events.types()).not.toContain('deployment.succeeded');
  });

  it('records an unanswered provider as unresolved, never failed', async () => {
    reset();
    const { service, provider } = build({
      provider: new SimulatedDeploymentProvider({ deploy: ['timeout'] }),
    });

    const { record } = await service.deploy(request());

    expect(record.state).toBe('unresolved');
    expect(record.reason).toMatch(/did not answer/);
    expect(record.providerDeploymentId).toBeNull();
    expect(provider.calls().deploy).toHaveLength(1);
  });

  it('does not report success when the deployment applies but the application is unhealthy', async () => {
    reset();
    const { service, events, alerts } = build({
      provider: new SimulatedDeploymentProvider({ health: 'unhealthy' }),
      alerts: new RecordingAlerts(),
    });

    const { record } = await service.deploy(request());

    expect(record.state).toBe('failed');
    expect(record.reason).toMatch(/did not verify/);
    expect(record.verification?.checks.find((check) => check.name === 'health')?.outcome).toBe(
      'failed',
    );
    expect(events.types()).not.toContain('deployment.succeeded');
    expect(alerts?.raised.map((alert) => alert.rule)).toContain('deployment.outcome');
  });

  it('does not report success when the target is running a different release', async () => {
    reset();
    const { service } = build({
      provider: new SimulatedDeploymentProvider({ observe: 'other-release' }),
    });

    const { record } = await service.deploy(request());

    expect(record.state).toBe('failed');
    expect(record.verification?.checks.find((check) => check.name === 'identity')?.outcome).toBe(
      'failed',
    );
  });

  it('records an unanswerable health check as unknown, not failed', async () => {
    reset();
    const { service } = build({ provider: new SimulatedDeploymentProvider({ health: 'throw' }) });

    const { record } = await service.deploy(request());

    expect(record.state).toBe('unresolved');
    expect(record.verification?.checks.find((check) => check.name === 'health')?.outcome).toBe(
      'unknown',
    );
  });
});

describe('a lost acknowledgement is reconciled, not retried', () => {
  it('leaves the outcome unknown and asks the provider instead of deploying again', async () => {
    reset();
    // The provider applied the change and the answer never arrived.
    const provider = new SimulatedDeploymentProvider({ deploy: ['lost-ack'] });
    const { service, store } = build({ provider });

    const { record } = await service.deploy(request());
    expect(record.state).toBe('unresolved');
    expect(provider.calls().deploy).toHaveLength(1);

    clock += 60_000;
    const report = await reconcileDeployments({
      store,
      provider,
      staleAfterMs: 30_000,
      now: () => clock,
    });

    expect(report.resolved).toHaveLength(1);
    expect(report.resolved[0]?.resolvedState).toBe('succeeded');
    expect(report.resolved[0]?.reason).toMatch(/reports rel-42 running/);
    // The reconciliation asked the provider; it did not deploy again.
    expect(provider.calls().deploy).toHaveLength(1);
  });

  it('ignores deployments that already settled', async () => {
    reset();
    const { service, store } = build();

    const { record } = await service.deploy(request());
    expect(record.state).toBe('succeeded');

    clock += 60_000;
    // An unreachable provider would otherwise make this look in-flight, which is the point: the sweep
    // never asks about a deployment that is finished.
    const report = await reconcileDeployments({
      store,
      provider: new SimulatedDeploymentProvider({ observe: 'throw' }),
      staleAfterMs: 30_000,
      now: () => clock,
    });

    expect(report.scanned).toBe(0);
    expect(report.resolved).toHaveLength(0);
  });

  it('defers an in-flight deployment while the provider is unreachable', async () => {
    reset();
    const { service, store, provider } = build({
      provider: new SimulatedDeploymentProvider({ deploy: ['lost-ack'], observe: 'throw' }),
    });

    const { record } = await service.deploy(request());
    expect(record.state).toBe('unresolved');

    clock += 60_000;
    const report = await reconcileDeployments({
      store,
      provider,
      staleAfterMs: 30_000,
      now: () => clock,
    });

    expect(report.resolved).toHaveLength(0);
    expect(report.deferred).toHaveLength(1);
    expect(report.deferred[0]?.reason).toMatch(/could not be reached/);
    expect((await store.get(record.deploymentId))?.state).toBe('unresolved');
  });

  it('resolves a deployment that never reached the provider as failed', async () => {
    reset();
    const provider = new SimulatedDeploymentProvider();
    const { store } = build({ provider });
    // Failure injection: a record abandoned between recording intent and calling the provider.
    await store.create(abandoned('dep-abandoned', 'preparing'));

    clock += 60_000;
    const report = await reconcileDeployments({
      store,
      provider,
      staleAfterMs: 30_000,
      now: () => clock,
    });

    expect(report.resolved[0]?.resolvedState).toBe('failed');
    expect(report.resolved[0]?.reason).toMatch(/never reached the provider/);
    expect(provider.calls().deploy).toHaveLength(0);
  });

  it('resolves a reconcilable record to unresolved when the provider answers "unknown"', async () => {
    reset();
    const { store } = build();
    // A record abandoned in a reconcilable state that is not yet `unresolved`.
    await store.create(abandoned('dep-stuck', 'deploying'));
    // The provider answers, and the answer is that it does not know.
    const forgetful = new SimulatedDeploymentProvider({ observe: 'unknown' });

    clock += 60_000;
    const report = await reconcileDeployments({
      store,
      provider: forgetful,
      staleAfterMs: 30_000,
      now: () => clock,
    });

    expect(report.resolved[0]?.resolvedState).toBe('unresolved');
    expect((await store.get('dep-stuck'))?.state).toBe('unresolved');
  });

  it('does not re-resolve a record already in the target state (no every-sweep rewrite)', async () => {
    reset();
    // The provider applied the change and the answer never arrived, so the record is already unresolved.
    const provider = new SimulatedDeploymentProvider({ deploy: ['lost-ack'] });
    const { service, store } = build({ provider });
    const { record } = await service.deploy(request());
    expect(record.state).toBe('unresolved');
    const forgetful = new SimulatedDeploymentProvider({ observe: 'unknown' });

    clock += 60_000;
    const report = await reconcileDeployments({
      store,
      provider: forgetful,
      staleAfterMs: 30_000,
      now: () => clock,
    });

    // The provider still answers `unknown`, but the record is already `unresolved`: re-writing it would
    // re-fire `onResolved` on every sweep, so `resolve` reports no change and nothing is resolved.
    expect(report.resolved).toHaveLength(0);
    expect((await store.get(record.deploymentId))?.state).toBe('unresolved');
  });
});

describe('reconciliation maps a rollback to rolled_back, not succeeded', () => {
  it('resolves a stale rollback_pending record whose expected release is running to rolled_back', async () => {
    reset();
    const { store } = build();
    const previous = release({ releaseId: 'rel-41', artifactId: 'art-41', digest: digest(41) });
    await store.create({
      ...abandoned('dep-rollback', 'rollback_pending'),
      release: previous,
      rollbackOf: 'dep-broken',
      mechanism: 'traffic-switch',
    });

    const observing = {
      observe: () =>
        Promise.resolve({
          kind: 'running' as const,
          providerDeploymentId: 'container-1',
          release: previous,
          detail: 'container-1 is running rel-41',
        }),
    };

    clock += 60_000;
    const report = await reconcileDeployments({
      store,
      provider: observing,
      staleAfterMs: 30_000,
      now: () => clock,
    });

    expect(report.resolved).toHaveLength(1);
    // A rollback that took effect is `rolled_back`, never `succeeded`: the record says it reverts a
    // deployment (`rollbackOf`), so resolving it to `succeeded` would misreport what happened.
    expect(report.resolved[0]?.resolvedState).toBe('rolled_back');
    expect((await store.get('dep-rollback'))?.state).toBe('rolled_back');
  });
});

describe('rollback is performed as the provider actually supports it', () => {
  it('switches traffic back and verifies the result', async () => {
    reset();
    const provider = new SimulatedDeploymentProvider({
      capabilities: { rollback: 'traffic-switch' },
    });
    const { service } = build({ provider });
    const previous = release({ releaseId: 'rel-41', artifactId: 'art-41', digest: digest(41) });

    const { record } = await service.rollback(rollbackRequest({ release: previous }));

    expect(record.state).toBe('rolled_back');
    expect(record.mechanism).toBe('traffic-switch');
    expect(provider.calls().rollback).toHaveLength(1);
    expect(provider.calls().deploy).toHaveLength(0);
    expect(record.verification?.outcome).toBe('verified');
  });

  it('a rollback to a release that succeeded earlier is performed, not answered as a repeat', async () => {
    reset();
    const provider = new SimulatedDeploymentProvider({
      capabilities: { rollback: 'traffic-switch' },
    });
    const { service } = build({ provider });
    const previous = release({ releaseId: 'rel-41', artifactId: 'art-41', digest: digest(41) });

    // The situation a rollback exists for: the release now known good was deployed successfully, and
    // the bad release replaced it afterwards.
    const good = await service.deploy(request({ release: previous }));
    const bad = await service.deploy(request());
    expect(good.record.state).toBe('succeeded');
    expect(bad.record.state).toBe('succeeded');

    const { record } = await service.rollback({
      ...request({ release: previous }),
      rollbackOf: bad.record.deploymentId,
    });

    expect(record.state).toBe('rolled_back');
    expect(record.mechanism).toBe('traffic-switch');
    expect(provider.calls().rollback).toHaveLength(1);
    // A new record: the rollback is its own deployment, not the original one reported back.
    expect(record.deploymentId).not.toBe(good.record.deploymentId);
    expect(record.rollbackOf).toBe(bad.record.deploymentId);
  });

  it('models a redeploy of a known-good artifact as redeploy-artifact, not as a rollback', async () => {
    reset();
    const provider = new SimulatedDeploymentProvider({
      capabilities: { rollback: 'redeploy-artifact' },
    });
    const { service } = build({ provider });
    const previous = release({ releaseId: 'rel-41', digest: digest(41) });

    const { record } = await service.rollback(rollbackRequest({ release: previous }));

    expect(record.state).toBe('rolled_back');
    expect(record.mechanism).toBe('redeploy-artifact');
    // It is a new deployment that reaches an old state, and it is recorded as one.
    expect(provider.calls().deploy).toHaveLength(1);
    expect(provider.calls().rollback).toHaveLength(0);
  });

  it('refuses a rollback the provider cannot perform', async () => {
    reset();
    const provider = new SimulatedDeploymentProvider({ capabilities: { rollback: 'none' } });
    const { service } = build({ provider });

    const { record } = await service.rollback(rollbackRequest());

    expect(record.state).toBe('rejected');
    expect(record.reason).toMatch(/no rollback mechanism/);
    expect(provider.calls().deploy).toHaveLength(0);
    expect(provider.calls().rollback).toHaveLength(0);
  });

  it('does not report rolled_back when the rollback does not verify', async () => {
    reset();
    const provider = new SimulatedDeploymentProvider({
      capabilities: { rollback: 'traffic-switch' },
      health: 'unhealthy',
    });
    const { service } = build({ provider });

    const { record } = await service.rollback(rollbackRequest());

    expect(record.state).toBe('failed');
    expect(record.state).not.toBe('rolled_back');
  });

  it('needs a live-system authorization of its own', async () => {
    reset();
    const { service, provider } = build({
      policy: new PolicyEngine({ allowedActions: ['deploy'] }),
    });

    const { record } = await service.rollback(rollbackRequest());

    expect(record.state).toBe('rejected');
    expect(record.reason).toMatch(/rollback/);
    expect(provider.calls().rollback).toHaveLength(0);
  });
});

describe('the audit trail', () => {
  it('records who, what, where, the result and the verification — and nothing else', async () => {
    reset();
    const { service, events } = build();

    await service.deploy(request());

    const recorded = events.events.map((event) => event.payload as Record<string, unknown>);
    for (const payload of recorded) {
      // Every event carries enough to reconstruct who did what, where, and with what result.
      for (const required of [
        'deploymentId',
        'runId',
        'projectId',
        'environment',
        'service',
        'releaseId',
        'artifactId',
        'digest',
        'source',
        'verificationRef',
        'state',
        'detail',
      ]) {
        expect(Object.keys(payload)).toContain(required);
      }
      // Nothing dumps a whole object it was handed, so no credential can ride along.
      expect(JSON.stringify(payload)).not.toMatch(/password|secret|token|api[_-]?key/i);
    }
    const verified = recorded.at(-1);
    expect(verified?.verificationRef).toBe('verify-run-7');
    expect(verified?.runId).toBe('run-1');
    expect(verified?.environment).toBe('staging');
    // The monitoring handoff names the signal to watch rather than asserting someone is watching.
    const monitoring = verified?.monitoring as { kpi: string } | undefined;
    expect(monitoring?.kpi).toBe('builder.deploy.failures');
  });
});

describe('project isolation', () => {
  it("does not return another project's deployment", async () => {
    reset();
    const { service, store } = build();

    const { record } = await service.deploy(request());

    expect(await store.get(record.deploymentId, 'proj-1')).not.toBeNull();
    expect(await store.get(record.deploymentId, 'proj-2')).toBeNull();
  });

  it('keeps two projects’ deployments apart in the identity lookup', async () => {
    reset();
    const { service, provider } = build();

    await service.deploy(request());
    await service.deploy(request({ target: target({ projectId: 'proj-2' }) }));

    // Same release, same environment, different project: a separate deployment, and neither is a repeat.
    expect(provider.calls().deploy).toHaveLength(2);
  });
});

describe('retry policy is stated per operation', () => {
  it('classifies reads as retryable and state-changing operations as they actually are', () => {
    const idempotent = new SimulatedDeploymentProvider({
      capabilities: { idempotentDeploy: true, rollback: 'traffic-switch' },
    });
    const unknown = new SimulatedDeploymentProvider({
      capabilities: { idempotentDeploy: false, rollback: 'redeploy-artifact' },
    });

    expect(retryClassOf('observe', idempotent)).toBe('retryable');
    expect(retryClassOf('health', unknown)).toBe('retryable');
    expect(retryClassOf('deploy', idempotent)).toBe('idempotent');
    expect(retryClassOf('deploy', unknown)).toBe('requires-reconciliation');
    expect(retryClassOf('rollback', idempotent)).toBe('idempotent');
    expect(retryClassOf('rollback', unknown)).toBe('requires-reconciliation');
  });
});

describe('preflight', () => {
  it('names every check it ran, so a refusal can be explained', () => {
    const report = preflight({
      target: target(),
      release: release(),
      provider: new SimulatedDeploymentProvider(),
    });

    expect(report.ok).toBe(true);
    expect(report.findings.map((finding) => finding.check)).toEqual([
      'release.release-id',
      'release.artifact-id',
      'release.digest',
      'release.source-immutable',
      'release.verification',
      'target.project',
      'target.service',
      'target.environment',
    ]);
  });
});

function abandoned(deploymentId: string, state: DeploymentRecord['state']): DeploymentRecord {
  return {
    deploymentId,
    runId: 'run-abandoned',
    target: target(),
    release: release(),
    strategy: null,
    rollbackOf: null,
    mechanism: null,
    state,
    reason: null,
    provider: 'simulated',
    providerDeploymentId: null,
    findings: [],
    verification: null,
    createdAt: new Date(clock).toISOString(),
    updatedAt: new Date(clock).toISOString(),
  };
}
