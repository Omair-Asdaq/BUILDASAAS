import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  InMemoryDeploymentStore,
  SimulatedDeploymentProvider,
  createDeploymentHandler,
  deploymentBinding,
} from '@buildasaas/deployment';
import type { ImageBuildInput } from '@buildasaas/deployment';
import { Tracer } from '@buildasaas/observability';
import { PolicyEngine } from '@buildasaas/policy';
import {
  InMemoryEffectLedger,
  InMemoryEventSink,
  InMemoryRunStore,
  NO_PROVENANCE,
  RunExecutor,
} from '@buildasaas/runtime';
import type { RunRequest, StageContext, StageHandler, StageOutcome, StageSpec } from '@buildasaas/runtime';
import { afterAll, describe, expect, it } from 'vitest';

import {
  PACKAGE_STAGE,
  PACKAGE_STAGE_SPEC,
  REQUEST_DEPLOY_ACTION,
  createPackageHandler,
  loadReleaseConfig,
  registryHost,
  releaseRunIdFor,
} from './release.js';
import type { ReleaseConfig } from './release.js';

const DIGEST = 'c'.repeat(64);
const scratch = mkdtempSync(join(tmpdir(), 'release-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const context = (runId: string): StageContext => ({
  runId,
  stageKey: PACKAGE_STAGE,
  params: {},
  span: new Tracer().startTrace(runId).root('stage'),
});

const CONFIG: ReleaseConfig = {
  projectId: 'invoices',
  service: 'web',
  environment: 'staging',
  repository: 'buildasaas/app',
  deployStage: 'deploy',
};

function harness(
  events: { type: string; payload: unknown }[],
  fail?: Error,
  /** The authorizer the handler consults for a registry push; unused when the config does not push. */
  policy: PolicyEngine = new PolicyEngine({ allowedActions: ['package', 'egress'] }),
  config: ReleaseConfig = CONFIG,
) {
  const builds: ImageBuildInput[] = [];
  const queued: { step: string; input: unknown }[] = [];
  const handler = createPackageHandler(config, {
    builder: {
      build: (input) => {
        builds.push(input);
        return fail === undefined
          ? Promise.resolve({
              reference: input.tag,
              digest: DIGEST,
              dockerfile: 'configured' as const,
              pushed: input.push === true,
            })
          : Promise.reject(fail);
      },
    },
    workspaceOf: (runId) => join('/runs', runId, 'workspace'),
    events: { readByRun: () => Promise.resolve(events) },
    queue: {
      submit: (input) => {
        queued.push({ step: 'submit', input });
        return Promise.resolve('created');
      },
    },
    actor: 'deployer',
    policy,
  });
  return { builds, queued, handler };
}

const REVIEWED = [
  { type: 'stage.succeeded', payload: { runId: 'build-1', key: 'plan' } },
  { type: 'stage.succeeded', payload: { runId: 'build-1', key: 'review' } },
];

function executePackage(handler: StageHandler, policy: PolicyEngine, stage: StageSpec) {
  const events = new InMemoryEventSink();
  const executor = new RunExecutor({
    tracer: new Tracer(),
    policy,
    eventLog: events,
    effects: new InMemoryEffectLedger(),
    runs: new InMemoryRunStore(),
    handlers: { [PACKAGE_STAGE]: handler },
    resolveProvenance: NO_PROVENANCE,
  });
  return { events, result: executor.execute({
    runId: 'build-1', actor: 'operator', kind: 'build', stages: [stage],
  }) };
}

describe('releasing a reviewed build', () => {
  it('does not let a caller describe packaging as a permitted read', async () => {
    const { builds, queued, handler } = harness(REVIEWED);
    const { result, events } = executePackage(handler, new PolicyEngine({ allowedActions: ['read'] }), {
      key: PACKAGE_STAGE, action: 'read', resource: 'image:workspace',
    });

    expect((await result).stages[0]?.status).toBe('denied');
    expect(events.types()).toContain('stage.denied');
    expect(builds).toEqual([]);
    expect(queued).toEqual([]);
  });

  it('rejects a different resource before building or asking for approval', async () => {
    const { builds, queued, handler } = harness(REVIEWED);
    const { result } = executePackage(
      handler,
      new PolicyEngine({ allowedActions: ['package'], approvalThreshold: 'write' }),
      { ...PACKAGE_STAGE_SPEC, resource: 'harmless-looking' },
    );
    expect((await result).stages[0]?.status).toBe('denied');
    expect(builds).toEqual([]);
    expect(queued).toEqual([]);
  });

  it('still enforces policy and approval for a correctly described package', async () => {
    const { builds, queued, handler } = harness(REVIEWED);
    const denied = executePackage(handler, new PolicyEngine({ allowedActions: ['read'] }), PACKAGE_STAGE_SPEC);
    expect((await denied.result).stages[0]?.status).toBe('denied');
    const held = executePackage(
      handler,
      new PolicyEngine({ allowedActions: ['package'], approvalThreshold: 'write' }),
      PACKAGE_STAGE_SPEC,
    );
    expect((await held.result).stages[0]?.status).toBe('blocked');
    expect(builds).toEqual([]);
    expect(queued).toEqual([]);
  });

  it('permits correctly described packaging when policy allows it', async () => {
    const { builds, queued, handler } = harness(REVIEWED);
    const { result } = executePackage(handler, new PolicyEngine({ allowedActions: ['package'] }), PACKAGE_STAGE_SPEC);
    expect((await result).status).toBe('succeeded');
    expect(builds).toHaveLength(1);
    expect(queued.map((call) => call.step)).toEqual(['submit']);
  });

  it('refuses a configured registry push before building when egress is not allowed', async () => {
    const pushing: ReleaseConfig = { ...CONFIG, repository: 'ghcr.io/acme/app', push: true };
    const { builds, queued, handler } = harness(REVIEWED, undefined, new PolicyEngine({ allowedActions: ['package'] }), pushing);
    const { result } = executePackage(handler, new PolicyEngine({ allowedActions: ['package'] }), PACKAGE_STAGE_SPEC);

    const stage = (await result).stages[0];
    expect(stage?.status).toBe('failed');
    expect(stage?.detail).toMatch(/policy deny for egress on ghcr\.io/);
    // Nothing was built and no release run was queued: the push was refused before the build.
    expect(builds).toEqual([]);
    expect(queued).toEqual([]);
  });

  it('pushes to the named registry once egress is allowed', async () => {
    const pushing: ReleaseConfig = { ...CONFIG, repository: 'ghcr.io/acme/app', push: true };
    const policy = new PolicyEngine({ allowedActions: ['package', 'egress'] });
    const { builds, handler } = harness(REVIEWED, undefined, policy, pushing);
    const { result } = executePackage(handler, policy, PACKAGE_STAGE_SPEC);

    expect((await result).status).toBe('succeeded');
    expect(builds).toEqual([
      { contextDir: join('/runs', 'build-1', 'workspace'), tag: 'ghcr.io/acme/app:build-1', push: true },
    ]);
  });

  it('names the registry a repository reference pushes to', () => {
    expect(registryHost('ghcr.io/acme/app')).toBe('ghcr.io');
    expect(registryHost('registry.local:5000/app')).toBe('registry.local:5000');
    expect(registryHost('localhost/app')).toBe('localhost');
    // No registry part: Docker pushes these to Docker Hub.
    expect(registryHost('buildasaas/app')).toBe('docker.io');
    expect(registryHost('app')).toBe('docker.io');
  });

  it('builds the workspace into an image and queues one release run that asks to deploy it', async () => {
    const { builds, queued, handler } = harness(REVIEWED);
    const { detail } = await handler.run(context('build-1'));

    expect(builds).toEqual([{ contextDir: join('/runs', 'build-1', 'workspace'), tag: 'buildasaas/app:build-1' }]);
    expect(queued.map((call) => call.step)).toEqual(['submit']);
    const request = queued[0]?.input as RunRequest;
    expect(request).toMatchObject({ runId: 'release-build-1', kind: 'release', actor: 'deployer' });
    expect(request.stages).toEqual([
      {
        key: 'deploy',
        action: REQUEST_DEPLOY_ACTION,
        // The label `deploymentBinding` derives from the params below — one function, one shape.
        resource: 'deployment:invoices:staging',
        params: {
          projectId: 'invoices',
          environment: 'staging',
          service: 'web',
          release: {
            releaseId: 'build-1',
            artifactId: 'buildasaas/app:build-1',
            digest: DIGEST,
            source: 'buildasaas/app:build-1',
            verification: { passed: true, reference: 'run build-1: its review stage succeeded' },
          },
        },
      },
    ]);
    expect(detail).toContain('release run release-build-1 recorded for dispatch to deploy it to invoices/staging/web');
    expect(releaseRunIdFor('build-1')).toBe('release-build-1');
    expect(PACKAGE_STAGE_SPEC).toMatchObject({ key: 'package', action: 'package', retrySafe: true });

    // The producer and the deployment registration must agree on the label, or the executor would refuse
    // every release run as a forged one. The registration derives it from the same params it is given.
    const stage = request.stages[0];
    if (stage === undefined) {
      throw new Error('the release run has no stage');
    }
    expect(
      deploymentBinding({ ...context(request.runId), stageKey: stage.key, params: stage.params ?? {} }),
    ).toEqual({ action: stage.action, resource: stage.resource });
  });

  it('queues a stage the deployment handler deploys, once an operator approves it', async () => {
    const { queued, handler } = harness(REVIEWED);
    await handler.run(context('build-1'));
    const request = queued[0]?.input as RunRequest;
    const stage = request.stages[0];
    if (stage === undefined) {
      throw new Error('the release run has no stage');
    }

    // The deployment's own boundary, as the worker registers it: a human-only policy on `deploy`.
    let approved = false;
    const raised: string[][] = [];
    const deploy = createDeploymentHandler(
      {
        provider: new SimulatedDeploymentProvider(),
        policy: new PolicyEngine({ allowedActions: ['deploy'], breakers: { humanOnly: true } }),
        store: new InMemoryDeploymentStore(),
        events: new InMemoryEventSink(),
        environments: () => Promise.resolve(['staging']),
        resolveProvenance: (id) => Promise.resolve(id === 'prov-1' ? 'trusted' : null),
        approvals: () => Promise.resolve({ approved, by: approved ? 'ops' : null }),
      },
      {
        actor: 'deployer',
        provenanceId: 'prov-1',
        approvals: {
          raise: (input) => {
            raised.push(input.operations);
            approved = true;
            return Promise.resolve({ record: { outcome: 'approved' as const } });
          },
        },
      },
    );
    const result = await deploy.run({
      ...context(request.runId),
      stageKey: stage.key,
      params: stage.params ?? {},
    });

    expect(raised).toHaveLength(1);
    expect(raised[0]?.[0]).toContain('"projectId":"invoices"');
    expect(raised[0]?.[0]).toContain('"releaseId":"build-1"');
    expect(raised[0]?.[0]).toMatch(/action-sha256:[a-f0-9]{64}/);
    expect(result.detail).toMatch(/succeeded/);
  });

  it('refuses a run whose review did not succeed, and builds nothing', async () => {
    const { builds, queued, handler } = harness([{ type: 'stage.failed', payload: { runId: 'build-2', key: 'review' } }]);
    const refused = await handler.run(context('build-2')).catch((error: unknown) => error);
    expect((refused as StageOutcome).outcome).toBe('failed');
    expect((refused as StageOutcome).message).toContain('no review stage that succeeded');
    expect(builds).toEqual([]);
    expect(queued).toEqual([]);
  });

  it('fails the stage, queueing nothing, when the image does not build', async () => {
    const { queued, handler } = harness(REVIEWED, new Error('docker build failed (exit 1): npm ERR!'));
    const failed = await handler.run(context('build-1')).catch((error: unknown) => error);
    expect((failed as StageOutcome).message).toBe(
      'release: the image could not be built — docker build failed (exit 1): npm ERR!',
    );
    expect(queued).toEqual([]);
  });
});

describe('release configuration', () => {
  it('is off without a project, and needs a service with it', () => {
    expect(loadReleaseConfig({})).toBeUndefined();
    expect(() => loadReleaseConfig({ RELEASE_PROJECT_ID: 'p' })).toThrow(/RELEASE_SERVICE is required/);
  });

  it('defaults to staging, the default repository and the first deployment stage', () => {
    expect(loadReleaseConfig({ RELEASE_PROJECT_ID: 'p', RELEASE_SERVICE: 'web', DEPLOYMENT_STAGES: 'ship, deploy' })).toEqual({
      projectId: 'p',
      service: 'web',
      environment: 'staging',
      repository: 'buildasaas/app',
      deployStage: 'ship',
    });
  });

  it('reads the Dockerfile at boot, and refuses what it cannot use', () => {
    const dockerfile = join(scratch, 'Dockerfile.release');
    writeFileSync(dockerfile, 'FROM node:22-alpine\n', 'utf8');
    const base = { RELEASE_PROJECT_ID: 'p', RELEASE_SERVICE: 'web' };
    expect(loadReleaseConfig({ ...base, RELEASE_DOCKERFILE: dockerfile })?.dockerfile).toBe('FROM node:22-alpine\n');
    expect(() => loadReleaseConfig({ ...base, RELEASE_DOCKERFILE: join(scratch, 'missing') })).toThrow(/names no file/);
    expect(() => loadReleaseConfig({ ...base, RELEASE_ENVIRONMENT: 'moon' })).toThrow(/RELEASE_ENVIRONMENT must be one of/);
    expect(() => loadReleaseConfig({ ...base, RELEASE_IMAGE_REPOSITORY: 'Not Valid' })).toThrow(/not a valid repository/);
  });

  it('pushes only when asked, and only to a named registry or namespace', () => {
    const base = { RELEASE_PROJECT_ID: 'p', RELEASE_SERVICE: 'web' };
    expect(loadReleaseConfig(base)?.push).toBeUndefined();
    expect(
      loadReleaseConfig({ ...base, RELEASE_PUSH: '1', RELEASE_IMAGE_REPOSITORY: 'registry.local/app' })?.push,
    ).toBe(true);
    expect(() => loadReleaseConfig({ ...base, RELEASE_PUSH: '1', RELEASE_IMAGE_REPOSITORY: 'app' })).toThrow(
      /needs RELEASE_IMAGE_REPOSITORY to name a registry/,
    );
    expect(() => loadReleaseConfig({ ...base, RELEASE_PUSH: 'yes' })).toThrow(/RELEASE_PUSH must be 0 or 1/);
  });
});
