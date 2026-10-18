import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Tracer } from '@buildasaas/observability';
import type { ImageBuildInput } from '@buildasaas/deployment';
import type { RunRequest, StageContext, StageOutcome } from '@buildasaas/runtime';
import { afterAll, describe, expect, it } from 'vitest';

import {
  PACKAGE_STAGE,
  PACKAGE_STAGE_SPEC,
  REQUEST_DEPLOY_ACTION,
  createPackageHandler,
  loadReleaseConfig,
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

function harness(events: { type: string; payload: unknown }[], fail?: Error) {
  const builds: ImageBuildInput[] = [];
  const queued: { step: string; input: unknown }[] = [];
  const handler = createPackageHandler(CONFIG, {
    builder: {
      build: (input) => {
        builds.push(input);
        return fail === undefined
          ? Promise.resolve({ reference: input.tag, digest: DIGEST, dockerfile: 'configured' as const })
          : Promise.reject(fail);
      },
    },
    workspaceOf: (runId) => join('/runs', runId, 'workspace'),
    events: { readByRun: () => Promise.resolve(events) },
    queue: {
      request: (input) => {
        queued.push({ step: 'request', input });
        return Promise.resolve();
      },
      start: (input) => {
        queued.push({ step: 'start', input });
        return Promise.resolve();
      },
    },
    actor: 'deployer',
  });
  return { builds, queued, handler };
}

const REVIEWED = [
  { type: 'stage.succeeded', payload: { runId: 'build-1', key: 'plan' } },
  { type: 'stage.succeeded', payload: { runId: 'build-1', key: 'review' } },
];

describe('releasing a reviewed build', () => {
  it('builds the workspace into an image and queues one release run that asks to deploy it', async () => {
    const { builds, queued, handler } = harness(REVIEWED);
    const { detail } = await handler.run(context('build-1'));

    expect(builds).toEqual([{ contextDir: join('/runs', 'build-1', 'workspace'), tag: 'buildasaas/app:build-1' }]);
    expect(queued.map((call) => call.step)).toEqual(['request', 'start']);
    expect(queued[0]?.input).toEqual({ runId: 'release-build-1', kind: 'release', actor: 'deployer' });
    const { request } = queued[1]?.input as { request: RunRequest };
    expect(request).toMatchObject({ runId: 'release-build-1', kind: 'release', actor: 'deployer' });
    expect(request.stages).toEqual([
      {
        key: 'deploy',
        action: REQUEST_DEPLOY_ACTION,
        resource: 'deployment:invoices/staging/web',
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
    expect(detail).toContain('release run release-build-1 queued to deploy it to invoices/staging/web');
    expect(releaseRunIdFor('build-1')).toBe('release-build-1');
    expect(PACKAGE_STAGE_SPEC).toMatchObject({ key: 'package', action: 'package', retrySafe: true });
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
});
