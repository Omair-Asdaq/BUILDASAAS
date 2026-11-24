import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  DeploymentService,
  DockerComposeProvider,
  verifyDeployment,
} from '@buildasaas/deployment';
import type { DeploymentProvider, ReleaseIdentity } from '@buildasaas/deployment';
import {
  PostgresApprovalStore,
  PostgresDeploymentStore,
  PostgresEventLog,
  PostgresKillSwitchStore,
  PostgresProvenanceStore,
  createPool,
  runMigrations,
  MemoryGovernor,
  PostgresKnowledgeStore,
} from '@buildasaas/memory';
import { operateStageHandlers, OPERATE_STAGE } from '@buildasaas/deployment';
import { Tracer } from '@buildasaas/observability';
import { PolicyEngine } from '@buildasaas/policy';
import type { StageContext } from '@buildasaas/runtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { eventLogAlertSink } from './index.js';
import { portfolioStageHandlers, PORTFOLIO_STAGE } from './portfolio-stage.js';
import { runAlertRemediation } from './remediation-job.js';

/**
 * The whole loop as **one flow**, against a real Docker daemon and real PostgreSQL:
 *
 *   deploy (immutable image, by digest) → verify (identity + health from the provider) →
 *   an injected incident → the `operate` stage probes health, raises `deployment.outcome` →
 *   the remediation loop diagnoses a rollback, asks a human, gets an approval, and rolls back through
 *   `DeploymentService` → the redeploy is verified by digest and recorded.
 *
 * Every half of this was proven separately (`docker-compose.integration.test.ts`,
 * `remediation.integration.test.ts`, `operate-handler.test.ts`). This test exists to prove they are one
 * chain: the alert the operate stage raises is the alert the remediation loop consumes, and the release
 * the loop rolls back to is the one the deploy stage verified.
 *
 * Gated on `DEPLOYMENT_DOCKER=1` **and** `DATABASE_URL`: it needs both the daemon and the store, so a run
 * without either skips it and says which, rather than counting it as a pass.
 */
// verify-db:requires DEPLOYMENT_DOCKER=1
const dockerEnabled = process.env.DEPLOYMENT_DOCKER === '1';
const databaseUrl = process.env.DATABASE_URL ?? '';
const enabled = dockerEnabled && databaseUrl !== '';

const STAMP = Date.now();
const project = `buildasaas-loop-${String(STAMP)}`;
const IMAGE_STABLE = 'alpine:3';
const IMAGE_BROKEN = 'redis:7';
let workdir = '';

function docker(args: string[]): void {
  spawnSync('docker', args, { stdio: 'ignore' });
}

function imageDigest(image: string): string {
  spawnSync('docker', ['pull', '--quiet', image], { stdio: 'ignore' });
  const inspected = spawnSync('docker', ['image', 'inspect', '--format', '{{.Id}}', image], {
    encoding: 'utf8',
  });
  if (inspected.status !== 0) {
    throw new Error(`docker image inspect ${image} failed: ${inspected.stderr}`);
  }
  return inspected.stdout.trim().replace(/^sha256:/, '');
}

function release(id: string, source: string): ReleaseIdentity {
  return {
    releaseId: id,
    artifactId: `art-${id}`,
    digest: imageDigest(source),
    source,
    verification: { passed: true, reference: `build-${id}` },
  };
}

describe.skipIf(!enabled)('deploy -> operate -> remediate -> reverify, one flow', () => {
  let pool!: ReturnType<typeof createPool>;
  let eventLog!: PostgresEventLog;
  let deployments!: PostgresDeploymentStore;
  let approvals!: PostgresApprovalStore;
  let killSwitches!: PostgresKillSwitchStore;
  let provenance!: PostgresProvenanceStore;
  let knowledge!: MemoryGovernor;
  let provider!: DeploymentProvider;
  let service!: DeploymentService;
  let provenanceId = '';
  let stable!: ReleaseIdentity;
  let broken!: ReleaseIdentity;
  let brokenDigest = '';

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
      artifactId: `loop-${String(STAMP)}`,
      sourceKind: 'build',
      taint: 'trusted',
    });
    provenanceId = trusted.id;

    workdir = mkdtempSync(join(tmpdir(), 'buildasaas-loop-'));
    writeFileSync(
      join(workdir, 'compose.staging.yml'),
      [
        'services:',
        '  web:',
        '    image: ${RELEASE_IMAGE}',
        '    command: ["sh", "-c", "sleep 600"]',
        '    healthcheck:',
        '      test: ["CMD", "true"]',
        '      interval: 1s',
        '      timeout: 2s',
        '      retries: 3',
        '',
      ].join('\n'),
    );
    provider = new DockerComposeProvider({
      composeFile: join(workdir, 'compose.staging.yml'),
      service: 'web',
      project,
      behaviouralCheck: ['sh', '-c', 'echo ok'],
    });
    // A health probe that reports the broken release unhealthy and the stable one healthy, keyed on the
    // release identity. This is how an incident after a real deploy looks: the release is in place but
    // the service is not healthy. Every other method delegates to the real Docker provider.
    const realProvider = provider;
    const healthAware: DeploymentProvider = {
      name: realProvider.name,
      capabilities: () => realProvider.capabilities(),
      deploy: (request) => realProvider.deploy(request),
      observe: (input) => realProvider.observe(input),
      health: (request) =>
        request.release.digest === brokenDigest
          ? Promise.resolve({ healthy: false, status: 'unhealthy' as const, detail: 'loop-test: service exited 1' })
          : realProvider.health(request),
      rollback: (request) => realProvider.rollback(request),
      // `refuseTarget` is a bound method on the real provider; delegate so `this` stays correct.
      ...(realProvider.refuseTarget === undefined
        ? {}
        : { refuseTarget: (target: Parameters<NonNullable<DeploymentProvider['refuseTarget']>>[0]) => realProvider.refuseTarget!(target) }),
    };
    service = new DeploymentService({
      provider: healthAware,
      policy: new PolicyEngine({ allowedActions: ['deploy', 'rollback', 'remediate'] }),
      store: deployments,
      events: eventLog,
      environments: () => Promise.resolve(['staging']),
      resolveProvenance: (id) => provenance.taintOf(id),
      // The service raises `deployment.outcome` on a release that did not verify; the remediation loop
      // reads that same log. Wiring it here is what makes Deploy/Operate -> Improve one chain.
      alerts: eventLogAlertSink(eventLog),
      // The worker's own rule: an approval is read from the store and must name the operation.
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

    stable = release('rel-stable', IMAGE_STABLE);
    broken = release('rel-broken', IMAGE_BROKEN);
    brokenDigest = broken.digest;
  }, 240_000);

  afterAll(async () => {
    if (pool !== undefined) {
      docker(['compose', '-f', join(workdir, 'compose.staging.yml'), '-p', project, 'down', '-v', '--remove-orphans']);
      rmSync(workdir, { recursive: true, force: true });
      await pool.end();
    }
  }, 180_000);

  it('deploys a stable release, verifies it, injects an incident, and remediates with an approval', async () => {
    const runId = `it-loop-${String(STAMP)}`;
    const target = { projectId: `proj-${String(STAMP)}`, environment: 'staging' as const, service: 'web' };

    // `deploy` is a live-system action, so the service requires a recorded approval that names the exact
    // operation. This is the same gate the real deployment handler raises; the test records it rather
    // than bypassing it.
    await approvals.record({
      id: randomUUID(),
      runId,
      stageId: 'deploy',
      gateKey: 'deployment',
      operations: ['deploy web to staging'],
      requiredRoles: [],
      raisedAt: STAMP,
      decidedAt: STAMP,
      outcome: 'approved',
      actor: 'human:loop-test-approver',
      role: null,
      rationale: 'approved the staging deploy',
      latencyMs: 1,
    });

    // 1. Deploy the stable release and verify identity + health from the provider's own report.
    const deployedStable = await service.deploy({
      actor: 'system:loop-test',
      runId,
      target,
      release: stable,
      trustLabel: 'trusted',
      provenanceId,
    });
    expect(deployedStable.record.state).toBe('succeeded');
    const verifyStable = await verifyDeployment(provider, {
      target,
      release: stable,
      providerDeploymentId: deployedStable.record.providerDeploymentId ?? '',
    });
    expect(verifyStable.checks.find((check) => check.name === 'identity')?.outcome).toBe('passed');
    expect(verifyStable.checks.find((check) => check.name === 'health')?.outcome).toBe('passed');

    // 1b. Operate: the stage reads the record and probes the provider. A healthy release passes and
    //     raises nothing — proving the operate stage is in the flow, not just a unit.
    const operate = operateStageHandlers({
      deployments,
      provider,
      alerts: eventLogAlertSink(eventLog),
      events: eventLog,
    })[OPERATE_STAGE];
    const healthyContext: StageContext = {
      runId,
      stageKey: OPERATE_STAGE,
      params: { deploymentId: deployedStable.record.deploymentId ?? '', projectId: target.projectId },
      span: new Tracer().startTrace(runId).root(OPERATE_STAGE),
    };
    const healthyProbe = await operate!.run(healthyContext);
    expect(healthyProbe.detail).toContain("provider reports 'healthy'");

    // 2. Inject an incident: deploy the broken release over the stable one. Its health check fails, so
    //    the deployment service does not verify it and records it not-succeeded; it raises the same
    //    `deployment.outcome` alert the remediation loop reads.
    const deployedBroken = await service.deploy({
      actor: 'system:loop-test',
      runId,
      target,
      release: broken,
      trustLabel: 'trusted',
      provenanceId,
    });
    expect(deployedBroken.record.state).not.toBe('succeeded');

    // 3. A human approves the rollback the loop will derive from the broken target.
    await approvals.record({
      id: randomUUID(),
      runId,
      stageId: 'alerts.remediate',
      gateKey: 'remediation.rollback',
      operations: ['rollback web to staging'],
      requiredRoles: [],
      raisedAt: STAMP,
      decidedAt: STAMP,
      outcome: 'approved',
      actor: 'human:loop-test-approver',
      role: null,
      rationale: 'approved the rollback after the broken release failed health',
      latencyMs: 1,
    });

    // 4. Improve: the loop reads the alert the deployment service raised, diagnoses a rollback, and
    //    returns to the last known-good release through the same service. The event log is shared with
    //    other suites, so target *this* run's alert by its sequence rather than the first one seen.
    const ourAlert = (await eventLog.read(2_000))
      .filter((event) => event.type === 'alert.raised')
      .find((event) => (event.payload as { runId?: string }).runId === runId);
    expect(ourAlert).toBeDefined();
    const report = await runAlertRemediation({
      eventLog,
      policy: new PolicyEngine({ allowedActions: ['remediate', 'rollback'] }),
      killSwitches,
      approvals,
      knowledge,
      rollback: { service, store: deployments, provenanceId },
    });
    const result = report.results.find((entry) => entry.alertSeq === ourAlert?.seq);
    expect(result).toBeDefined();
    expect(result?.rule).toBe('deployment.outcome');
    expect(result?.action).toBe('rollback');
    expect(result?.outcome).toBe('remediated');

    // 5. Reverify: what is actually running is the stable release, by digest — the loop returned the
    //    environment to the release the deploy stage originally verified.
    const observed = await provider.observe({ target, release: stable, providerDeploymentId: null });
    expect(observed.kind).toBe('running');
    expect(observed.release?.digest).toBe(stable.digest);
    expect(observed.release?.digest).not.toBe(broken.digest);

    // 6. Portfolio: the final stage decides from this run's own evidence — a verified deployment exists —
    //    and records the decision with the traceability backbone. It is not a literal.
    const portfolio = portfolioStageHandlers({
      deployments,
      runStatus: () => Promise.resolve('succeeded'),
      events: eventLog,
    })[PORTFOLIO_STAGE];
    const portfolioDetail = await portfolio!.run({
      runId,
      stageKey: PORTFOLIO_STAGE,
      params: { productId: target.projectId, requirementIds: [`${target.projectId}:req-1`] },
      span: new Tracer().startTrace(runId).root(PORTFOLIO_STAGE),
    });
    expect(portfolioDetail.detail).toContain('Portfolio decision');
    expect(portfolioDetail.detail).toContain('expand');
    expect(portfolioDetail.detail).toContain('backbone link(s)');
  }, 600_000);
});
