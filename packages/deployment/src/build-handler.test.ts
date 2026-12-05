import { InMemoryArtifactStore } from '@buildasaas/runtime';
import type { StageContext } from '@buildasaas/runtime';
import { describe, expect, it } from 'vitest';

import { imageBuildStageHandlers } from './build-handler.js';
import { ImageBuildFailed } from './image-builder.js';
import type { ImageBuilder } from './image-builder.js';
import { createDeploymentHandler } from './handler.js';
import type { DeploymentService, DeploymentServiceDeps } from './service.js';
import type { DeploymentRecord, DeploymentRequest } from './types.js';

const RUN = 'run-1';
const TARGET = { projectId: 'proj-1', service: 'web', environment: 'staging' as const };

function context(
  params: Record<string, unknown>,
  stageKey = 'build-image',
  runId = RUN,
): StageContext {
  return { runId, stageKey, params, span: undefined } as unknown as StageContext;
}

function verification(accepted = true, independent = true) {
  return {
    kind: 'verification' as const,
    v: 1 as const,
    accepted,
    independent,
    family: 'family-b',
    findings: [],
    detail: 'accepted',
    upstream: 'build-hash-1',
  };
}

function image(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'image' as const,
    v: 1 as const,
    imageRef: 'example/buildasaas/proj-1/web:rel-1',
    digest: 'a'.repeat(64),
    contextDigest: 'b'.repeat(64),
    releaseId: 'rel-1',
    target: TARGET,
    verificationRef: 'review:build-hash-1',
    upstream: 'build-hash-1',
    ...overrides,
  };
}

describe('the image build stage', () => {
  it('refuses to build work that has no verification artifact', async () => {
    const store = new InMemoryArtifactStore();
    const builder = { build: () => Promise.resolve({} as never) } as unknown as ImageBuilder;
    const handlers = imageBuildStageHandlers({
      builder,
      workspaceFor: () => '/tmp/nope',
      artifactsForRun: () => store,
      stages: ['build-image'],
    });
    await expect(handlers['build-image']!.run(context({ ...TARGET }))).rejects.toThrow(
      /no verification artifact/,
    );
  });

  it('refuses a rejected or non-independent review before the builder is called', async () => {
    for (const [accepted, independent] of [
      [false, true],
      [true, false],
    ] as const) {
      const store = new InMemoryArtifactStore();
      await store.append(RUN, verification(accepted, independent));
      let calls = 0;
      const builder = {
        build: () => {
          calls += 1;
          return Promise.resolve({} as never);
        },
      } as unknown as ImageBuilder;
      const handlers = imageBuildStageHandlers({
        builder,
        workspaceFor: () => '/tmp/nope',
        artifactsForRun: () => store,
        stages: ['build-image'],
      });
      await expect(handlers['build-image']!.run(context({ ...TARGET }))).rejects.toThrow(
        /did not accept the work independently/,
      );
      expect(calls).toBe(0);
    }
  });

  it('records the built identity as a durable image artifact', async () => {
    const store = new InMemoryArtifactStore();
    await store.append(RUN, verification());
    const builder: ImageBuilder = {
      build: (request) => {
        expect(request.target).toEqual(TARGET);
        expect(request.verification.reference).toBe('build-hash-1');
        return Promise.resolve({
          imageRef: 'example/buildasaas/proj-1/web:rel-1',
          digest: 'a'.repeat(64),
          contextDigest: 'b'.repeat(64),
          releaseId: 'rel-1',
          log: 'ok',
        });
      },
    };
    const handlers = imageBuildStageHandlers({
      builder,
      workspaceFor: () => '/tmp/workspace',
      artifactsForRun: () => store,
      stages: ['build-image'],
    });
    const result = await handlers['build-image']!.run(context({ ...TARGET }));
    expect(result.detail).toContain('sha256:aaaaaaaaaaaa');
    expect(await store.latest(RUN, 'image')).toMatchObject({
      digest: 'a'.repeat(64),
      target: TARGET,
      verificationRef: 'review:build-hash-1',
    });
  });

  it('maps a definite refusal to failed and an indeterminate result to unresolved', async () => {
    const store = new InMemoryArtifactStore();
    await store.append(RUN, verification());
    for (const [error, message] of [
      [new ImageBuildFailed('bad dockerfile'), /bad dockerfile/],
      [new Error('docker daemon vanished'), /without a definite result/],
    ] as const) {
      const handlers = imageBuildStageHandlers({
        builder: { build: () => Promise.reject(error) },
        workspaceFor: () => '/tmp/workspace',
        artifactsForRun: () => store,
        stages: ['build-image'],
      });
      await expect(handlers['build-image']!.run(context({ ...TARGET }))).rejects.toThrow(message);
    }
  });

  it('packages a named source run and files the image on its own run', async () => {
    // A deploy run builds another run's reviewed workspace. The refusals still apply to the *source*
    // run's review, so a run with no accepted review cannot be shipped by naming it.
    const source = new InMemoryArtifactStore();
    await source.append(RUN, verification());
    const own = new InMemoryArtifactStore();
    const built: string[] = [];
    const handlers = imageBuildStageHandlers({
      builder: {
        build: (request) => {
          built.push(request.runId);
          return Promise.resolve({
            imageRef: 'example/buildasaas/proj-1/web:rel-1',
            digest: 'a'.repeat(64),
            contextDigest: 'b'.repeat(64),
            releaseId: 'rel-1',
            log: 'ok',
          });
        },
      },
      workspaceFor: (runId) => `/tmp/${runId}`,
      // The source run's store and the deploy run's store are different files in production; the fake
      // answers for each by run id, which is what the handler must ask for.
      artifactsForRun: (runId) => (runId === RUN ? source : own),
      stages: ['build-image'],
    });

    const result = await handlers['build-image']!.run(
      context({ ...TARGET, sourceRun: RUN }, 'build-image', 'deploy-run'),
    );
    expect(built).toEqual([RUN]);
    expect(result.detail).toContain(`from run '${RUN}'`);
    // Filed on the deploy run, which is the run whose `deploy` stage reads `fromRun`.
    expect(await own.latest('deploy-run', 'image')).not.toBeNull();
    // Never filed on the source run: its own artifacts record what it built for itself.
    expect(await source.latest(RUN, 'image')).toBeNull();
  });

  it('refuses a source run whose review was not accepted, and one that names itself blankly', async () => {
    const source = new InMemoryArtifactStore();
    await source.append(RUN, verification(false, true));
    const handlers = imageBuildStageHandlers({
      builder: { build: () => Promise.reject(new Error('must not build')) },
      workspaceFor: (runId) => `/tmp/${runId}`,
      artifactsForRun: (runId) => (runId === RUN ? source : new InMemoryArtifactStore()),
      stages: ['build-image'],
    });
    await expect(
      handlers['build-image']!.run(context({ ...TARGET, sourceRun: RUN }, 'build-image')),
    ).rejects.toThrow(/did not accept the work independently/);
    await expect(
      handlers['build-image']!.run(context({ ...TARGET, sourceRun: '  ' }, 'build-image')),
    ).rejects.toThrow(/'sourceRun' must be a non-empty run id/);
  });
});

describe('deploying the image a run built', () => {
  it('reads the recorded image when fromRun is set, and refuses a caller-supplied release', async () => {
    const store = new InMemoryArtifactStore();
    await store.append(RUN, image());
    let seen: DeploymentRequest | undefined;
    const record = {
      deploymentId: 'dep-1',
      runId: RUN,
      target: TARGET,
      release: image() as never,
      state: 'succeeded',
      reason: 'verified',
    } as unknown as DeploymentRecord;
    const service = {
      deploy: (request: DeploymentRequest) => {
        seen = request;
        return Promise.resolve({ record, requestedOperation: 'deploy' as const });
      },
    } as unknown as DeploymentService;
    const handler = createDeploymentHandler({} as DeploymentServiceDeps, {
      actor: 'deployer',
      service,
      artifactsForRun: () => store,
    });

    const result = await handler.run(
      context(
        {
          ...TARGET,
          fromRun: true,
        },
        'deploy',
      ),
    );
    expect(result.detail).toContain('succeeded');
    expect(seen?.release.digest).toBe('a'.repeat(64));
    expect(seen?.release.source).toBe('example/buildasaas/proj-1/web:rel-1');

    const second = createDeploymentHandler({} as DeploymentServiceDeps, {
      actor: 'deployer',
      service,
      artifactsForRun: () => store,
    });
    await expect(
      second.run(
        context(
          {
            ...TARGET,
            fromRun: true,
            release: {
              releaseId: 'x',
              artifactId: 'x',
              digest: 'c'.repeat(64),
              source: 'x',
            },
          },
          'deploy',
        ),
      ),
    ).rejects.toThrow(/mutually exclusive/);
  });

  it('refuses fromRun when no image was recorded', async () => {
    const handler = createDeploymentHandler({} as DeploymentServiceDeps, {
      actor: 'deployer',
      service: { deploy: () => Promise.reject(new Error('must not deploy')) } as unknown as DeploymentService,
      artifactsForRun: () => new InMemoryArtifactStore(),
    });
    await expect(
      handler.run(context({ ...TARGET, fromRun: true }, 'deploy')),
    ).rejects.toThrow(/no built image/);
  });
});
