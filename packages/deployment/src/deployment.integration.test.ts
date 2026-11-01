import { PolicyEngine } from '@buildasaas/policy';
import { InMemoryEventSink } from '@buildasaas/runtime';
import {
  PostgresDeploymentStore,
  PostgresProvenanceStore,
  createPool,
  runMigrations,
} from '@buildasaas/memory';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { reconcileDeployments } from './reconcile.js';
import { DeploymentService, approvalOperation } from './service.js';
import { SimulatedDeploymentProvider } from './simulated-provider.js';
import type { DeploymentRecord, DeploymentRequest, DeploymentStore } from './types.js';

const databaseUrl = process.env.DATABASE_URL ?? '';

/**
 * Unique per suite execution, and every assertion is scoped to this project id — the shared `deployment`
 * table is never truncated, because a sibling gated suite may be reading it (docs/VERIFYING.md).
 */
const PROJECT = `proj-deployment-${Date.now()}`;

/** The provenance id this suite's substantiating resolver trusts; the real read is tested separately. */
const TEST_PROVENANCE = `${PROJECT}-provenance`;

/**
 * The deployment subsystem at the database.
 *
 * This suite is also where the two packages' types meet: `PostgresDeploymentStore` is assigned to the
 * `DeploymentStore` port here, so a drift between the persisted shape and the interface the service
 * consumes is a compile error rather than something discovered in production.
 */
describe.skipIf(databaseUrl === '')('deployment <-> postgres integration', () => {
  let pool: ReturnType<typeof createPool>;
  let store: PostgresDeploymentStore;
  let provenance: PostgresProvenanceStore;

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    store = new PostgresDeploymentStore(pool);
    provenance = new PostgresProvenanceStore(pool);
  });

  afterAll(async () => {
    // Only this suite's rows, keyed to the project id and run id it generated.
    await pool.query('DELETE FROM deployment WHERE project_id = $1', [PROJECT]);
    await pool.query('DELETE FROM provenance WHERE artifact_id LIKE $1', [`${PROJECT}%`]);
    await pool.end();
  });

  function serviceWith(
    provider: SimulatedDeploymentProvider,
    port: DeploymentStore,
    options: {
      resolveProvenance?: (id: string) => Promise<'trusted' | 'untrusted' | null>;
      /** The service's clock, which writes `created_at`. Injected when a test needs an old record. */
      now?: () => number;
    } = {},
  ): DeploymentService {
    return new DeploymentService({
      provider,
      policy: new PolicyEngine({ allowedActions: ['deploy', 'rollback'] }),
      store: port,
      events: new InMemoryEventSink(),
      environments: () => Promise.resolve(['development', 'staging', 'production']),
      approvals: () => Promise.resolve({ approved: true, by: 'human:release-manager' }),
      // Production requires a behavioural check before a deployment reads verified.
      smoke: {
        name: 'smoke',
        run: () => Promise.resolve({ passed: true, detail: 'the release answers' }),
      },
      // The trust test passes the *real* store read instead of this stand-in.
      resolveProvenance:
        options.resolveProvenance ??
        ((id) => Promise.resolve(id === TEST_PROVENANCE ? 'trusted' : null)),
      ...(options.now === undefined ? {} : { now: options.now }),
    });
  }

  function request(overrides: Partial<DeploymentRequest> = {}): DeploymentRequest {
    return {
      actor: 'agent:devops',
      runId: `${PROJECT}-run`,
      target: { projectId: PROJECT, environment: 'production', service: 'api' },
      release: {
        releaseId: `${PROJECT}-rel-1`,
        artifactId: `${PROJECT}-art-1`,
        digest: 'b'.repeat(64),
        source: 'c'.repeat(40),
        verification: { passed: true, reference: `${PROJECT}-verify` },
      },
      trustLabel: 'trusted',
      provenanceId: TEST_PROVENANCE,
      ...overrides,
    };
  }

  it('persists a blocked result when an approval names a different release digest', async () => {
    const original = request();
    original.release.releaseId = `${PROJECT}-approval-scope`;
    const approvedOperation = approvalOperation('deploy', original);
    const provider = new SimulatedDeploymentProvider();
    const service = new DeploymentService({
      provider, policy: new PolicyEngine({ allowedActions: ['deploy'], breakers: { humanOnly: true } }),
      store, events: new InMemoryEventSink(), environments: () => Promise.resolve(['production']),
      resolveProvenance: () => Promise.resolve('trusted'),
      approvals: ({ operations }) => Promise.resolve({ approved: operations.includes(approvedOperation), by: 'ops' }),
    });
    const changed = { ...original, release: { ...original.release, digest: 'd'.repeat(64) } };
    const { record } = await service.deploy(changed);
    expect(record.state).toBe('blocked');
    expect((await store.findByKey({ ...changed.target, releaseId: changed.release.releaseId, digest: changed.release.digest }))?.state)
      .toBe('blocked');
    expect(provider.calls().deploy).toHaveLength(0);
  });

  it('persists rejection when policy stops a deployment before provider submission', async () => {
    let stopped = false;
    const provider = new SimulatedDeploymentProvider();
    const events = new InMemoryEventSink();
    const service = new DeploymentService({
      provider, policy: new PolicyEngine({ allowedActions: ['deploy'], liveKillSwitches: () => stopped
        ? [{ scope: 'global', scopeRef: null, enabled: true, reason: 'fixture switch' }] : [] }),
      store, events: { append: (input) => { if (input.type === 'deployment.deploying') stopped = true; return events.append(input); } },
      environments: () => Promise.resolve(['production']), resolveProvenance: () => Promise.resolve('trusted'),
      approvals: () => Promise.resolve({ approved: true, by: 'ops' }),
    });
    const input = request();
    input.release.releaseId = `${PROJECT}-policy-switch`;
    const { record } = await service.deploy(input);
    expect(record.state).toBe('rejected');
    expect((await store.findByKey({ ...input.target, releaseId: input.release.releaseId, digest: input.release.digest }))?.state)
      .toBe('rejected');
    expect(provider.calls().deploy).toHaveLength(0);
  });

  /** An in-flight record written straight to the store, for the sweeps and the index. */
  function pendingRecord(
    suffix: string,
    deploymentId: string,
    state: DeploymentRecord['state'],
  ): DeploymentRecord {
    const at = new Date().toISOString();
    return {
      deploymentId,
      runId: `${PROJECT}-run`,
      target: request().target,
      release: release(suffix),
      strategy: null,
      rollbackOf: null,
      mechanism: null,
      state,
      reason: null,
      provider: 'simulated',
      providerDeploymentId: null,
      findings: [],
      verification: null,
      createdAt: at,
      updatedAt: at,
    };
  }

  it('satisfies the store port, so a shape drift is a compile error', () => {
    const port: DeploymentStore = store;
    expect(typeof port.findByKey).toBe('function');
    expect(typeof port.listUnfinished).toBe('function');
    expect(typeof port.resolve).toBe('function');
  });

  it('deploys, verifies, and persists the record with the release it relied on', async () => {
    const provider = new SimulatedDeploymentProvider();
    const service = serviceWith(provider, store);

    const { record } = await service.deploy(request());

    expect(record.state).toBe('succeeded');
    const persisted = await store.get(record.deploymentId);
    expect(persisted?.state).toBe('succeeded');
    expect(persisted?.release.releaseId).toBe(`${PROJECT}-rel-1`);
    expect(persisted?.release.verification).toEqual({
      passed: true,
      reference: `${PROJECT}-verify`,
    });
    expect(persisted?.verification?.outcome).toBe('verified');
  });

  it('is idempotent at the database: a repeat does not deploy again', async () => {
    const provider = new SimulatedDeploymentProvider();
    const service = serviceWith(provider, store);
    const first = await service.deploy(request({ release: release('rel-2') }));

    const second = await service.deploy(request({ release: release('rel-2') }));

    expect(second.record.deploymentId).toBe(first.record.deploymentId);
    expect(provider.calls().deploy).toHaveLength(1);
  });

  it('refuses a second in-flight deployment of the same identity at the index', async () => {
    const inFlight = pendingRecord('rel-3', `${PROJECT}-inflight`, 'deploying');
    await store.create(inFlight);

    // The unique index is the serialization point: a duplicate in-flight row is rejected by the
    // database, which is what lets the service treat the loser of a race as a repeat.
    await expect(
      store.create({ ...inFlight, deploymentId: `${PROJECT}-inflight-racing` }),
    ).rejects.toThrow(/deployment_in_flight|duplicate key/);

    // A settled record does not block a later, deliberate attempt of the same release.
    expect(await store.resolve(inFlight.deploymentId, 'failed', 'settled for the test')).toBe(true);
    await expect(
      store.create({ ...inFlight, deploymentId: `${PROJECT}-inflight-later`, state: 'requested' }),
    ).resolves.toBeUndefined();
  });

  it('keeps projects apart through the query, not only in the caller', async () => {
    const provider = new SimulatedDeploymentProvider();
    const service = serviceWith(provider, store);
    const { record } = await service.deploy(request({ release: release('rel-4') }));

    expect(await store.get(record.deploymentId, PROJECT)).not.toBeNull();
    expect(await store.get(record.deploymentId, 'some-other-project')).toBeNull();
  });

  it('resolves an abandoned deployment from the provider, not by re-deploying', async () => {
    const provider = new SimulatedDeploymentProvider({ deploy: ['lost-ack'] });
    // The record is written five minutes in the past deliberately. Staleness is decided by the
    // *database's* clock (`created_at < now()`), and this record's `created_at` comes from the app's
    // clock — a different clock, whose offset from the database's varies with load. A record created
    // "now" is therefore only accidentally stale; an abandoned deployment is genuinely old, and saying
    // so removes the dependency on host/container clock skew.
    const past = Date.now() - 5 * 60_000;
    const service = serviceWith(provider, store, { now: () => past });
    // The change was applied and the answer was lost, so no provider handle was recorded.
    const { record } = await service.deploy(request({ release: release('rel-5') }));
    expect(record.state).toBe('unresolved');

    const report = await reconcileDeployments({
      store,
      provider,
      staleAfterMs: 0,
      now: () => Date.now(),
    });

    // Assert the shape of the sweep, not only its verdict: a failure then says which branch it took —
    // nothing selected (`scanned` low), deferred (provider unreachable), or resolved with a verdict.
    expect(report.scanned).toBeGreaterThanOrEqual(1);
    expect(report.deferred).toEqual([]);
    const finding = report.resolved.find((entry) => entry.deploymentId === record.deploymentId);
    expect(finding?.resolvedState).toBe('succeeded');
    expect((await store.get(record.deploymentId))?.state).toBe('succeeded');
    expect(provider.calls().deploy).toHaveLength(1);
  });

  it('resolves trust from the provenance table, so the boundary is real end to end', async () => {
    const trustedRecord = await provenance.record({
      artifactId: `${PROJECT}-trusted-art`,
      sourceKind: 'repo',
      taint: 'trusted',
    });
    const untrustedRecord = await provenance.record({
      artifactId: `${PROJECT}-untrusted-art`,
      sourceKind: 'web_fetch',
      taint: 'untrusted',
    });

    // The resolver is the real store read, not a fake.
    expect(await provenance.taintOf(trustedRecord.id)).toBe('trusted');
    expect(await provenance.taintOf(untrustedRecord.id)).toBe('untrusted');
    // An id that is not a uuid asks about a record that cannot exist, and does not raise.
    expect(await provenance.taintOf('not-a-uuid')).toBeNull();

    const trusted = serviceWith(new SimulatedDeploymentProvider(), store, {
      resolveProvenance: (id) => provenance.taintOf(id),
    });
    const allowed = await trusted.deploy(
      request({
        release: release('rel-6'),
        trustLabel: 'trusted',
        provenanceId: trustedRecord.id,
      }),
    );
    expect(allowed.record.state).toBe('succeeded');

    const untrusted = serviceWith(new SimulatedDeploymentProvider(), store, {
      resolveProvenance: (id) => provenance.taintOf(id),
    });
    const refused = await untrusted.deploy(
      request({
        release: release('rel-7'),
        trustLabel: 'trusted',
        provenanceId: untrustedRecord.id,
      }),
    );
    expect(refused.record.state).toBe('rejected');
    expect(refused.record.reason).toMatch(/untrusted/);
  });
});

function release(suffix: string): DeploymentRequest['release'] {
  return {
    releaseId: `${PROJECT}-${suffix}`,
    artifactId: `${PROJECT}-${suffix}-art`,
    digest: 'd'.repeat(64),
    source: 'e'.repeat(40),
    verification: { passed: true, reference: `${PROJECT}-${suffix}-verify` },
  };
}
