import { randomUUID } from 'node:crypto';

import { DeploymentService, SimulatedDeploymentProvider, approvalOperation } from '@buildasaas/deployment';
import {
  MemoryGovernor,
  PostgresApprovalStore,
  PostgresDeploymentStore,
  PostgresEventLog,
  PostgresKillSwitchStore,
  PostgresKnowledgeStore,
  PostgresProvenanceStore,
  createPool,
  runMigrations,
} from '@buildasaas/memory';
import type { DeploymentRecordData } from '@buildasaas/memory';
import { PolicyEngine } from '@buildasaas/policy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { eventLogAlertSink } from './index.js';
import { integrationGate } from './integration.js';
import { REMEDIATION_ACTOR, runAlertRemediation } from './remediation-job.js';
import type { RemediationJobDeps } from './remediation-job.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
/** Unique per run: a sibling suite's rows must not make an assertion ambiguous. */
const STAMP = Date.now();

/** A complete deployment record, so the seeded rows match what the real store writes. */
function deploymentRecord(overrides: Partial<DeploymentRecordData> = {}): DeploymentRecordData {
  return {
    deploymentId: `dep-${randomUUID()}`,
    runId: null,
    target: { projectId: `proj-${String(STAMP)}`, environment: 'staging', service: 'web' },
    release: {
      releaseId: 'rel-a',
      artifactId: 'art-a',
      digest: 'a'.repeat(64),
      source: 'img:a',
      verification: { passed: true, reference: 'build-a' },
    },
    strategy: null,
    rollbackOf: null,
    mechanism: null,
    state: 'succeeded',
    reason: null,
    provider: 'simulated',
    providerDeploymentId: null,
    findings: [],
    verification: null,
    createdAt: new Date(STAMP).toISOString(),
    updatedAt: new Date(STAMP).toISOString(),
    ...overrides,
  };
}

/**
 * The alert consumer against real PostgreSQL: the alert is read back out of the event log, the
 * rollback goes through the real `DeploymentService` (with its own authorization, approval and
 * provenance rules), the deployment record is the verification, and the outcome lands in
 * `knowledge_item`. The provider is the simulated one — a real Docker stack is gated separately
 * (`DEPLOYMENT_DOCKER=1`) — so this leg proves the durable path, not a container.
 */
const gate = integrationGate(['DATABASE_URL']);

describe.skipIf(!gate.enabled)('the alert consumer <-> postgres', () => {
  let pool!: ReturnType<typeof createPool>;
  let eventLog!: PostgresEventLog;
  let deployments!: PostgresDeploymentStore;
  let approvals!: PostgresApprovalStore;
  let killSwitches!: PostgresKillSwitchStore;
  let provenance!: PostgresProvenanceStore;
  let knowledge!: MemoryGovernor;
  let provider!: SimulatedDeploymentProvider;
  let service!: DeploymentService;
  let provenanceId = '';

  /** The `policy` the loop and the service both read, so a test can change the allowlist. */
  function deps(allowed: string[]): RemediationJobDeps {
    return {
      eventLog,
      policy: new PolicyEngine({ allowedActions: allowed }),
      killSwitches,
      approvals,
      knowledge,
      rollback: { service, store: deployments, provenanceId },
    };
  }

  /** The seq of the alert this test just raised — the loop may also see alerts from sibling suites. */
  async function seqOfAlert(runId: string): Promise<number> {
    const events = await eventLog.read(2_000);
    const mine = [...events]
      .reverse()
      .find(
        (event) =>
          event.type === 'alert.raised' &&
          typeof event.payload === 'object' &&
          event.payload !== null &&
          (event.payload as { runId?: string }).runId === runId,
      );
    if (mine === undefined) {
      throw new Error(`no alert.raised event was found for run '${runId}'`);
    }
    return mine.seq;
  }

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    eventLog = new PostgresEventLog(pool);
    deployments = new PostgresDeploymentStore(pool);
    approvals = new PostgresApprovalStore(pool);
    killSwitches = new PostgresKillSwitchStore(pool);
    provenance = new PostgresProvenanceStore(pool);
    knowledge = new MemoryGovernor({ store: new PostgresKnowledgeStore(pool) });

    const trusted = await provenance.record({
      artifactId: `remediation-${String(STAMP)}`,
      sourceKind: 'build',
      taint: 'trusted',
    });
    provenanceId = trusted.id;

    provider = new SimulatedDeploymentProvider({ capabilities: { rollback: 'traffic-switch' } });
    service = new DeploymentService({
      provider,
      policy: new PolicyEngine({ allowedActions: ['remediate', 'rollback'] }),
      store: deployments,
      events: eventLog,
      environments: () => Promise.resolve(['staging']),
      resolveProvenance: (id) => provenance.taintOf(id),
      // The same rule the worker wires: an approval is read from the store and must name the operation.
      approvals: async ({ runId, operations }) => {
        const records = await approvals.listByRun(runId);
        const approved = records.find(
          (record) =>
            record.outcome === 'approved' &&
            record.actor !== null &&
            operations.every((operation) => record.operations.includes(operation)),
        );
        return approved === undefined
          ? { approved: false, by: null }
          : { approved: true, by: approved.actor };
      },
    });
  });

  afterAll(async () => {
    await killSwitches.set({
      scope: 'agent',
      scopeRef: REMEDIATION_ACTOR,
      enabled: false,
      reason: 'integration test teardown',
    });
    await pool.end();
  });

  it('reads an alert, rolls back through the deployment service, verifies and records knowledge', async () => {
    const runId = `it-remediation-${String(STAMP)}`;
    const target = { projectId: `proj-${String(STAMP)}`, environment: 'staging' as const, service: 'web' };
    const known = deploymentRecord({ runId, target, state: 'succeeded' });
    const broken = deploymentRecord({
      runId,
      target,
      state: 'failed',
      reason: 'deployment did not verify',
      release: { ...known.release, releaseId: 'rel-b', digest: 'b'.repeat(64), source: 'img:b' },
    });
    await deployments.create(known);
    await deployments.create(broken);

    // The deployment service now binds an approval to the exact rollback it authorizes (FA-042), so
    // the scripted approval must name the same canonical operation the service will compute.
    const rollbackOperation = approvalOperation('rollback', {
      actor: REMEDIATION_ACTOR,
      runId,
      target: broken.target,
      release: known.release,
      rollbackOf: broken.deploymentId,
      trustLabel: 'trusted',
      provenanceId,
    });

    await approvals.record({
      id: randomUUID(),
      runId,
      stageId: 'alerts.remediate',
      gateKey: 'remediation.rollback',
      // Two gates read this one decision, and each asks in its own vocabulary: the loop asks whether
      // it may act on this alert, and the deployment service asks for the exact live-system operation
      // it is about to perform. A human approving a rollback names both.
      operations: [`rollback run:${runId} for alert deployment.outcome`, rollbackOperation],
      requiredRoles: [],
      raisedAt: STAMP,
      decidedAt: STAMP,
      outcome: 'approved',
      actor: 'human:scripted-approver',
      role: null,
      rationale: 'scripted approver for the evaluation',
      latencyMs: 1,
    });

    await eventLogAlertSink(eventLog).raise({
      rule: 'deployment.outcome',
      severity: 'critical',
      message: 'deployment did not verify: web in staging',
      runId,
    });

    const seq = await seqOfAlert(runId);
    const before = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM knowledge_item WHERE topic = 'operations.remediation'`,
    );

    const report = await runAlertRemediation(deps(['remediate', 'rollback']));

    const result = report.results.find((entry) => entry.alertSeq === seq);
    expect(result?.outcome).toBe('remediated');

    // A new deployment record holds the rollback; the failed one is history and is not rewritten.
    const history = await deployments.listByRun(runId);
    const rollback = history.find((entry) => entry.state === 'rolled_back');
    expect(rollback?.rollbackOf).toBe(broken.deploymentId);
    expect(rollback?.mechanism).toBe('traffic-switch');
    expect((await deployments.get(broken.deploymentId))?.state).toBe('failed');

    // The verdict is durable in the event log, and the chain still verifies.
    const events = await eventLog.read(2_000);
    const handled = events.find(
      (event) =>
        event.type === 'remediation.handled' &&
        typeof event.payload === 'object' &&
        event.payload !== null &&
        (event.payload as { alertSeq?: number }).alertSeq === seq,
    );
    expect((handled?.payload as { outcome?: string }).outcome).toBe('remediated');
    expect(await eventLog.verify()).toEqual({ valid: true, brokenAtSeq: null });

    // The outcome is recorded as knowledge.
    const after = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM knowledge_item WHERE topic = 'operations.remediation'`,
    );
    expect(Number(after.rows[0]?.count ?? 0)).toBeGreaterThan(Number(before.rows[0]?.count ?? 0));

    // Consuming again finds nothing to do: the handled marker makes a redelivery idempotent.
    const second = await runAlertRemediation(deps(['remediate', 'rollback']));
    expect(second.results.filter((entry) => entry.alertSeq === seq)).toHaveLength(0);
  }, 60_000);

  it('recommends only when the allowlist denies the action, and touches nothing', async () => {
    const runId = `it-remediation-deny-${String(STAMP)}`;
    const target = { projectId: `proj-${String(STAMP)}`, environment: 'staging' as const, service: 'web' };
    const broken = deploymentRecord({ runId, target, state: 'failed', reason: 'did not verify' });
    await deployments.create(broken);

    await eventLogAlertSink(eventLog).raise({
      rule: 'deployment.outcome',
      severity: 'critical',
      message: 'deployment did not verify: web in staging',
      runId,
    });
    const seq = await seqOfAlert(runId);
    // The provider is shared across the file, so "nothing was attempted" is a comparison, not a zero.
    const rollbacksBefore = provider.calls().rollback.length;

    const report = await runAlertRemediation(deps(['read']));

    const result = report.results.find((entry) => entry.alertSeq === seq);
    expect(result?.outcome).toBe('recommended');
    expect(result?.detail).toMatch(/policy deny/);
    expect(provider.calls().rollback).toHaveLength(rollbacksBefore);
    expect((await deployments.get(broken.deploymentId))?.state).toBe('failed');
  }, 60_000);

  it('stops when a kill switch for the remediation principal is enabled', async () => {
    const runId = `it-remediation-kill-${String(STAMP)}`;
    await eventLogAlertSink(eventLog).raise({
      rule: 'deployment.outcome',
      severity: 'critical',
      message: 'deployment did not verify: web in staging',
      runId,
    });
    const seq = await seqOfAlert(runId);
    await killSwitches.set({
      scope: 'agent',
      scopeRef: REMEDIATION_ACTOR,
      enabled: true,
      reason: 'integration test',
    });

    try {
      const report = await runAlertRemediation(deps(['remediate', 'rollback']));
      const result = report.results.find((entry) => entry.alertSeq === seq);
      expect(result?.outcome).toBe('stopped');
    } finally {
      await killSwitches.set({
        scope: 'agent',
        scopeRef: REMEDIATION_ACTOR,
        enabled: false,
        reason: 'integration test teardown',
      });
    }
  }, 60_000);
});
