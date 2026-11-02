import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DockerComposeProvider } from './docker-compose-provider.js';
import type { DeployRequest, DeploymentProvider } from './provider.js';
import { verifyDeployment } from './verify.js';
import type { ReleaseIdentity } from './types.js';

/**
 * The real deployment mechanism, against a real Docker daemon.
 *
 * `simulated` proved the lifecycle; this proves a release can be **put somewhere and observed by
 * digest**. It brings a compose service up on each release's image, reports what is actually running,
 * runs a behavioural check inside the container, and re-applies an earlier image as the redeploy that
 * its capability declares. It is gated on Docker and declares that gate so `verify:db` names why it did
 * not run rather than counting a skip as a pass.
 */
// verify-db:requires DEPLOYMENT_DOCKER=1 — the dedicated Docker CI job sets this; the default run gates
// it off and says so.
const enabled = process.env.DEPLOYMENT_DOCKER === '1';

/** Images already provisioned for the other Docker suites; no registry pull is required. */
const IMAGE_A = 'alpine:3';
const IMAGE_B = 'redis:7';

const project = `buildasaas-dep-${String(Date.now())}`;
let workdir = '';

/** The image's content digest (its id, without `sha256:`): the provider verifies identity by it. */
function imageDigest(image: string): string {
  // Pulled first: the digest is read before compose would pull the image itself, and a runner that
  // has not provisioned it yet has nothing to inspect.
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

function requestFor(releaseIdentity: ReleaseIdentity): DeployRequest {
  return {
    deploymentId: `dep-${releaseIdentity.releaseId}`,
    target: { projectId: 'proj-1', environment: 'staging', service: 'web' },
    release: releaseIdentity,
  };
}

function docker(args: string[], env: NodeJS.ProcessEnv = process.env): number {
  return spawnSync('docker', args, { stdio: 'ignore', env }).status ?? 1;
}

describe.skipIf(!enabled)('docker compose provider <-> docker', () => {
  let provider: DeploymentProvider;
  let releaseA: ReleaseIdentity;
  let releaseB: ReleaseIdentity;

  beforeAll(() => {
    workdir = mkdtempSync(join(tmpdir(), 'buildasaas-compose-'));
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
    releaseA = release('rel-a', IMAGE_A);
    releaseB = release('rel-b', IMAGE_B);
    provider = new DockerComposeProvider({
      composeFile: join(workdir, 'compose.staging.yml'),
      service: 'web',
      project,
      behaviouralCheck: ['sh', '-c', 'echo ok'],
    });
  }, 180_000);

  afterAll(() => {
    // The compose file declares `image: ${RELEASE_IMAGE}`, so `down` needs the variable too — without
    // it Compose rejects the project as invalid and the stack is left behind.
    const env = { ...process.env, RELEASE_IMAGE: IMAGE_A };
    const down = docker(
      [
        'compose',
        '-f',
        join(workdir, 'compose.staging.yml'),
        '-p',
        project,
        'down',
        '-v',
        '--remove-orphans',
      ],
      env,
    );
    expect(down).toBe(0);
    const containers = spawnSync(
      'docker',
      ['ps', '-aq', '--filter', `label=com.docker.compose.project=${project}`],
      { encoding: 'utf8', env },
    );
    expect(containers.stdout.trim()).toBe('');
    const networks = spawnSync(
      'docker',
      ['network', 'ls', '-q', '--filter', `label=com.docker.compose.project=${project}`],
      { encoding: 'utf8', env },
    );
    expect(networks.stdout.trim()).toBe('');
    rmSync(workdir, { recursive: true, force: true });
  }, 120_000);

  it('deploys a release and verifies it by identity, health and behaviour', async () => {
    const deployed = await provider.deploy(requestFor(releaseA));
    expect(deployed.providerDeploymentId.length).toBeGreaterThan(0);

    const report = await verifyDeployment(provider, {
      target: requestFor(releaseA).target,
      release: releaseA,
      providerDeploymentId: deployed.providerDeploymentId,
    });

    expect(report.checks.find((check) => check.name === 'identity')?.outcome).toBe('passed');
    expect(report.checks.find((check) => check.name === 'health')?.outcome).toBe('passed');
  }, 180_000);

  it('reports a different release when another image is running (the digest is observed)', async () => {
    await provider.deploy(requestFor(releaseB));

    const observed = await provider.observe({
      target: requestFor(releaseB).target,
      release: releaseA,
      providerDeploymentId: null,
    });

    expect(observed.kind).toBe('other-release');
    expect(observed.detail).toContain(IMAGE_B);
  }, 180_000);

  it('declares its rollback as a redeploy of an artifact, never a traffic switch', async () => {
    // The subsystem calls `deploy` for a `redeploy-artifact` rollback, so this re-applies release A.
    const rolled = await provider.deploy(requestFor(releaseA));
    const observed = await provider.observe({
      target: requestFor(releaseA).target,
      release: releaseA,
      providerDeploymentId: rolled.providerDeploymentId,
    });

    expect(provider.capabilities().rollback).toBe('redeploy-artifact');
    expect(observed.kind).toBe('running');
    expect(observed.release?.digest).toBe(releaseA.digest);
  }, 180_000);
});
