import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import {
  DeploymentService,
  DockerComposeProvider,
  DockerImageBuilder,
  operateStageHandlers,
  OPERATE_STAGE,
  verifyDeployment,
} from '@buildasaas/deployment';
import type { BuiltImage, DeploymentProvider, ReleaseIdentity } from '@buildasaas/deployment';
import {
  MemoryGovernor,
  PostgresApprovalStore,
  PostgresDeploymentStore,
  PostgresEventLog,
  PostgresKnowledgeStore,
  PostgresProvenanceStore,
  createPool,
  runMigrations,
} from '@buildasaas/memory';
import { Tracer } from '@buildasaas/observability';
import { PolicyEngine } from '@buildasaas/policy';
import type { StageContext } from '@buildasaas/runtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { eventLogAlertSink } from './index.js';

/**
 * The single acceptance path the semester proposal asks for, as **one flow** against real
 * infrastructure:
 *
 *   source → real image build (DockerImageBuilder, from a run workspace) → deploy to local Compose
 *   staging → verify identity + health → the `operate` stage probes it healthy → an incident (a
 *   release whose health fails) → a human approval → a **fix** (the source is corrected and rebuilt) →
 *   reverify → redeploy the fixed release through the same service → knowledge (the repair is recorded
 *   as a verified lesson, project-scoped, and retrievable).
 *
 * What is *real* here: the Docker daemon, the image build, the Compose deploy, the provider's health and
 * identity observations, PostgreSQL (deployment records, approvals, event log, knowledge). What is
 * *deterministic*: the fix is an authored source change, not a live-model patch — this test proves the
 * release pipeline, not the model. The live-model build path is a separate, labelled concern.
 *
 * Gated on `DEPLOYMENT_DOCKER=1` **and** `DATABASE_URL`: without the daemon or the store it skips and
 * says which, rather than counting a pass.
 */
// verify-db:requires DEPLOYMENT_DOCKER=1
const dockerEnabled = process.env.DEPLOYMENT_DOCKER === '1';
const databaseUrl = process.env.DATABASE_URL ?? '';
const enabled = dockerEnabled && databaseUrl !== '';

const STAMP = Date.now();
const project = `buildasaas-accept-${String(STAMP)}`;
let workdir = '';

function docker(args: string[]): void {
  spawnSync('docker', args, { stdio: 'ignore' });
}

function releaseOf(built: BuiltImage, label: string): ReleaseIdentity {
  return {
    releaseId: `${label}-${built.releaseId}`,
    artifactId: `art-${label}-${built.releaseId}`,
    digest: built.digest,
    // The image ref the build tagged; the compose provider runs exactly this image.
    source: built.imageRef,
    verification: { passed: true, reference: `build-${built.releaseId}` },
  };
}

describe.skipIf(!enabled)('source → image → staging → incident → fix → redeploy → knowledge', () => {
  let pool!: ReturnType<typeof createPool>;
  let eventLog!: PostgresEventLog;
  let deployments!: PostgresDeploymentStore;
  let approvals!: PostgresApprovalStore;
  let knowledge!: MemoryGovernor;
  let provider!: DeploymentProvider;
  let service!: DeploymentService;
  let provenanceId = '';
  let dockerfile = '';
  let v1!: BuiltImage;
  let v2!: BuiltImage;
  let brokenDigest = '';

  /** Build a real image from a workspace whose `app.txt` is `version`. */
  async function build(version: string): Promise<BuiltImage> {
    const workspace = join(workdir, 'runs', `run-${version}`, 'workspace');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, 'app.txt'), `acceptance app ${version}\n`, 'utf8');
    return new DockerImageBuilder({
      guardRoot: workdir,
      dockerfile,
      contextRoot: join(workdir, 'context'),
      imageRepo: 'buildasaas-acceptance',
    }).build({
      runId: `accept-${version}-${String(STAMP)}`,
      workspacePath: workspace,
      target: { projectId: `proj-${String(STAMP)}`, service: 'web', environment: 'staging' },
      verification: { accepted: true, independent: true, reference: `review-${version}` },
    });
  }

  beforeAll(async () => {
    pool = createPool(databaseUrl);
    await runMigrations(pool);
    eventLog = new PostgresEventLog(pool);
    deployments = new PostgresDeploymentStore(pool);
    approvals = new PostgresApprovalStore(pool);
    knowledge = new MemoryGovernor({ store: new PostgresKnowledgeStore(pool) });
    const provenance = new PostgresProvenanceStore(pool);
    const trusted = await provenance.record({
      artifactId: `accept-${String(STAMP)}`,
      sourceKind: 'build',
      taint: 'trusted',
    });
    provenanceId = trusted.id;

    workdir = mkdtempSync(join(tmpdir(), 'buildasaas-accept-'));
    dockerfile = join(workdir, 'Dockerfile');
    writeFileSync(dockerfile, 'FROM alpine:3\nCMD ["sh", "-c", "sleep 600"]\n', 'utf8');
    // The base image must already be present: the builder builds with `--network none`.
    spawnSync('docker', ['pull', '--quiet', 'alpine:3'], { stdio: 'ignore' });
    spawnSync('docker', ['pull', '--quiet', 'redis:7'], { stdio: 'ignore' });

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

    const realProvider = new DockerComposeProvider({
      composeFile: join(workdir, 'compose.staging.yml'),
      service: 'web',
      project,
      behaviouralCheck: ['sh', '-c', 'echo ok'],
    });
    // The incident: one release's health fails while it is really running. Keyed on the digest, so the
    // fix (a different image) is healthy through the real provider. Every other call delegates.
    brokenDigest = (
      spawnSync('docker', ['image', 'inspect', '--format', '{{.Id}}', 'redis:7'], {
        encoding: 'utf8',
      }).stdout ?? ''
    )
      .trim()
      .replace(/^sha256:/, '');
    provider = {
      name: realProvider.name,
      capabilities: () => realProvider.capabilities(),
      deploy: (request) => realProvider.deploy(request),
      observe: (input) => realProvider.observe(input),
      health: (request) =>
        request.release.digest === brokenDigest
          ? Promise.resolve({
              healthy: false,
              status: 'unhealthy' as const,
              detail: 'acceptance: the release exited 1',
            })
          : realProvider.health(request),
      rollback: (request) => realProvider.rollback(request),
      ...(realProvider.refuseTarget === undefined
        ? {}
        : {
            refuseTarget: (target: Parameters<NonNullable<DeploymentProvider['refuseTarget']>>[0]) =>
              realProvider.refuseTarget(target),
          }),
    };
    service = new DeploymentService({
      provider,
      policy: new PolicyEngine({ allowedActions: ['deploy', 'rollback', 'remediate'] }),
      store: deployments,
      events: eventLog,
      environments: () => Promise.resolve(['staging']),
      resolveProvenance: (id) => provenance.taintOf(id),
      alerts: eventLogAlertSink(eventLog),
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

    // 0. The source: a v1 build from a run workspace. This is a real image, not a prebuilt tag.
    v1 = await build('v1');
    // The fix builds a genuinely different image (different context digest ⇒ different image id).
    v2 = await build('v2');
    expect(v1.digest).not.toBe(v2.digest);
  }, 600_000);

  afterAll(async () => {
    if (pool !== undefined) {
      docker(['compose', '-f', join(workdir, 'compose.staging.yml'), '-p', project, 'down', '-v', '--remove-orphans']);
      rmSync(workdir, { recursive: true, force: true });
      await pool.end();
    }
  }, 180_000);

  it('builds from source, deploys to staging, observes, fails, is fixed and redeployed, and records knowledge', async () => {
    const runId = `it-accept-${String(STAMP)}`;
    const target = {
      projectId: `proj-${String(STAMP)}`,
      environment: 'staging' as const,
      service: 'web',
    };

    const approveDeploy = async (): Promise<void> => {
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
        actor: 'human:acceptance-approver',
        role: null,
        rationale: 'approved the staging deploy',
        latencyMs: 1,
      });
    };
    await approveDeploy();

    const v1Release = releaseOf(v1, 'v1');
    const v2Release = releaseOf(v2, 'v2');
    const brokenRelease: ReleaseIdentity = {
      releaseId: 'rel-broken',
      artifactId: 'art-rel-broken',
      digest: brokenDigest,
      source: 'redis:7',
      verification: { passed: true, reference: 'build-rel-broken' },
    };

    // 1. Deploy the built v1 image to local staging and verify identity + health.
    const deployed = await service.deploy({
      actor: 'system:acceptance',
      runId,
      target,
      release: v1Release,
      trustLabel: 'trusted',
      provenanceId,
    });
    expect(deployed.record.state).toBe('succeeded');
    const verified = await verifyDeployment(provider, {
      target,
      release: v1Release,
      providerDeploymentId: deployed.record.providerDeploymentId ?? '',
    });
    expect(verified.checks.find((check) => check.name === 'identity')?.outcome).toBe('passed');
    expect(verified.checks.find((check) => check.name === 'health')?.outcome).toBe('passed');

    // 1b. Observe: the operate stage probes the running release and reports it healthy.
    const operate = operateStageHandlers({
      deployments,
      provider,
      alerts: eventLogAlertSink(eventLog),
      events: eventLog,
    })[OPERATE_STAGE];
    const observedHealthy = await operate!.run({
      runId,
      stageKey: OPERATE_STAGE,
      params: { deploymentId: deployed.record.deploymentId ?? '', projectId: target.projectId },
      span: new Tracer().startTrace(runId).root(OPERATE_STAGE),
    } satisfies StageContext);
    expect(observedHealthy.detail).toContain("provider reports 'healthy'");

    // 2. Incident: a release whose health fails. It really runs, but the provider reports it unhealthy,
    //    so the service does not verify it and raises `deployment.outcome`.
    const broken = await service.deploy({
      actor: 'system:acceptance',
      runId,
      target,
      release: brokenRelease,
      trustLabel: 'trusted',
      provenanceId,
    });
    expect(broken.record.state).not.toBe('succeeded');

    // 3. Approval for the redeploy the fix will need, recorded as the real handler does.
    await approvals.record({
      id: randomUUID(),
      runId,
      stageId: 'alerts.remediate',
      gateKey: 'deployment',
      operations: ['deploy web to staging'],
      requiredRoles: [],
      raisedAt: STAMP,
      decidedAt: STAMP,
      outcome: 'approved',
      actor: 'human:acceptance-approver',
      role: null,
      rationale: 'approved redeploying the fixed release',
      latencyMs: 1,
    });

    // 4. Fix → reverify → redeploy: the corrected source (v2) is built above, then deployed over the
    //    broken release through the same service, and verified by its own digest and health.
    const redeployed = await service.deploy({
      actor: 'system:acceptance',
      runId,
      target,
      release: v2Release,
      trustLabel: 'trusted',
      provenanceId,
    });
    expect(redeployed.record.state).toBe('succeeded');
    const reverified = await verifyDeployment(provider, {
      target,
      release: v2Release,
      providerDeploymentId: redeployed.record.providerDeploymentId ?? '',
    });
    expect(reverified.checks.find((check) => check.name === 'identity')?.outcome).toBe('passed');
    expect(reverified.checks.find((check) => check.name === 'health')?.outcome).toBe('passed');

    // 4b. What actually runs is the fixed image, by digest — not the broken release.
    const observed = await provider.observe({ target, release: v2Release, providerDeploymentId: null });
    expect(observed.kind).toBe('running');
    expect(observed.release?.digest).toBe(v2.digest);
    expect(observed.release?.digest).not.toBe(brokenDigest);

    // 5. Knowledge: the repair is recorded as a verified lesson tied to the redeploy that fixed it, and
    //    it is retrievable on the project (and not held only in memory).
    const lesson = await knowledge.observe({
      kind: 'discovery',
      statement: `a release whose health check fails is fixed by redeploying a rebuilt image (${v2.releaseId})`,
      topic: 'release-maintenance',
      scope: 'project',
      projectId: target.projectId,
      confidence: 0.7,
      provenance: {
        source: `deployment:${redeployed.record.deploymentId ?? 'unknown'}`,
        date: new Date().toISOString(),
        verificationStatus: 'independently-verified',
        files: [],
      },
      evidence: [
        {
          kind: 'deployment',
          summary: `redeployed ${v2.releaseId} and verified identity + health`,
          provenance: null,
          trustLabel: 'trusted',
          observedAt: new Date().toISOString(),
        },
      ],
      at: new Date().toISOString(),
    });
    expect(lesson.projectId).toBe(target.projectId);
    // The window must cover the corpus: the shared global/external layer accumulates across runs on this
    // never-reset database, and the default window would otherwise be filled by earlier items before
    // this run's lesson is reached — a fixture effect, not a product one.
    const corpusSize = (await new PostgresKnowledgeStore(pool).scopedItems(target.projectId)).length;
    const recalled = await knowledge.retrieve({
      task: 'how to fix an unhealthy release',
      projectId: target.projectId,
      maxItems: corpusSize + 1,
      maxChars: Number.MAX_SAFE_INTEGER,
    });
    expect(recalled.items.some((entry) => entry.item.id === lesson.id)).toBe(true);

    // The event log still verifies: every step above was recorded and the hash chain holds.
    expect(await eventLog.verify()).toMatchObject({ valid: true });
  }, 900_000);
});
