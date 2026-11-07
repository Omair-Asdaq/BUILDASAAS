import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DockerComposeProvider } from './docker-compose-provider.js';
import { DockerImageBuilder } from './image-builder.js';
import type { BuiltImage } from './image-builder.js';
import type { DeploymentProvider } from './provider.js';
import type { ReleaseIdentity } from './types.js';
import { verifyDeployment } from './verify.js';

// verify-db:requires DEPLOYMENT_DOCKER=1 — a real daemon builds the image and runs it.
const enabled = process.env.DEPLOYMENT_DOCKER === '1';
const project = `buildasaas-image-${String(Date.now())}`;

describe.skipIf(!enabled)('workspace image <-> docker', () => {
  let root = '';
  let built: BuiltImage;
  let provider: DeploymentProvider;
  let composeFile = '';

  beforeAll(async () => {
    // Build with `--network none`, so the base image must already be present.
    spawnSync('docker', ['pull', '--quiet', 'alpine:3'], { stdio: 'ignore' });
    root = mkdtempSync(join(tmpdir(), 'buildasaas-image-it-'));
    const workspace = join(root, 'runs', 'run-1', 'workspace');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, 'app.txt'), 'packaged from a run workspace', 'utf8');
    const dockerfile = join(root, 'Dockerfile');
    writeFileSync(dockerfile, 'FROM alpine:3\nCMD ["sh", "-c", "sleep 600"]\n', 'utf8');

    built = await new DockerImageBuilder({
      guardRoot: root,
      dockerfile,
      contextRoot: join(root, 'context'),
      imageRepo: 'buildasaas-test',
    }).build({
      runId: 'run-1',
      workspacePath: workspace,
      target: { projectId: 'proj-it', service: 'web', environment: 'staging' },
      verification: { accepted: true, independent: true, reference: 'review-hash' },
    });

    composeFile = join(root, 'compose.staging.yml');
    writeFileSync(
      composeFile,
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
      'utf8',
    );
    provider = new DockerComposeProvider({ composeFile, service: 'web', project });
  }, 300_000);

  afterAll(() => {
    if (composeFile !== '') {
      spawnSync('docker', ['compose', '-f', composeFile, '-p', project, 'down', '-v', '--remove-orphans'], {
        stdio: 'ignore',
      });
    }
    if (built !== undefined) {
      spawnSync('docker', ['rmi', '-f', built.imageRef], { stdio: 'ignore' });
    }
    if (root !== '') rmSync(root, { recursive: true, force: true });
  }, 180_000);

  it('builds a content-addressed image from the reviewed workspace and deploys it by identity', async () => {
    expect(built.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(built.contextDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(built.imageRef).toMatch(/^buildasaas-test\/proj-it\/web:/);

    const release: ReleaseIdentity = {
      releaseId: built.releaseId,
      artifactId: built.imageRef,
      digest: built.digest,
      source: built.imageRef,
      verification: { passed: true, reference: 'review-hash' },
    };
    const request = {
      deploymentId: `dep-${built.releaseId}`,
      target: { projectId: 'proj-it', environment: 'staging' as const, service: 'web' },
      release,
    };
    const deployed = await provider.deploy(request);
    const report = await verifyDeployment(provider, {
      target: request.target,
      release,
      providerDeploymentId: deployed.providerDeploymentId,
    });
    expect(report.checks.find((check) => check.name === 'identity')?.outcome).toBe('passed');
    expect(report.checks.find((check) => check.name === 'health')?.outcome).toBe('passed');
  }, 300_000);
});
