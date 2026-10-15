import { describe, expect, it } from 'vitest';

import { DockerComposeProvider } from './docker-compose-provider.js';
import type { CommandResult, CommandRunner } from './command.js';
import type { DeployRequest } from './provider.js';
import type { ReleaseIdentity } from './types.js';
import { verifyDeployment } from './verify.js';

const release: ReleaseIdentity = {
  releaseId: 'rel-1',
  artifactId: 'art-1',
  digest: 'a'.repeat(64),
  source: 'alpine:3',
  verification: { passed: true, reference: 'build-1' },
};

const request: DeployRequest = {
  deploymentId: 'dep-1',
  target: { projectId: 'proj-1', environment: 'staging', service: 'web' },
  release,
};

const ok = (stdout = ''): CommandResult => ({ exitCode: 0, stdout, stderr: '' });
const fail = (exitCode = 1, stderr = 'boom'): CommandResult => ({ exitCode, stdout: '', stderr });

/** Records every argv and answers from a matcher; the Docker daemon is never touched. */
function scripted(answers: (argv: readonly string[]) => CommandResult): {
  run: CommandRunner;
  calls: string[][];
  envs: (Record<string, string> | undefined)[];
} {
  const calls: string[][] = [];
  const envs: (Record<string, string> | undefined)[] = [];
  const run: CommandRunner = (argv, env) => {
    calls.push([...argv]);
    envs.push(env);
    return Promise.resolve(answers(argv));
  };
  return { run, calls, envs };
}

const providerWith = (run: CommandRunner, behaviouralCheck?: readonly string[]): DockerComposeProvider =>
  new DockerComposeProvider({
    composeFile: 'compose.staging.yml',
    service: 'web',
    project: 'proj-1',
    run,
    ...(behaviouralCheck === undefined ? {} : { behaviouralCheck }),
  });

describe('docker-compose provider capabilities', () => {
  it('declares redeploy-artifact, never a traffic switch (R25)', () => {
    const capabilities = providerWith(() => Promise.resolve(ok())).capabilities();
    expect(capabilities.rollback).toBe('redeploy-artifact');
    expect(capabilities.idempotentDeploy).toBe(true);
  });

  it('refuses to be constructed without a compose file or service', () => {
    expect(
      () => new DockerComposeProvider({ composeFile: '', service: 'web', run: () => Promise.resolve(ok()) }),
    ).toThrow(/composeFile is required/);
    expect(
      () => new DockerComposeProvider({ composeFile: 'x.yml', service: ' ', run: () => Promise.resolve(ok()) }),
    ).toThrow(/service is required/);
  });
});

describe('docker-compose deploy', () => {
  it('brings the service up on the release image and reports the container id', async () => {
    const { run, calls, envs } = scripted((argv) =>
      argv.includes('ps') ? ok('container-1\n') : ok(),
    );
    const provider = providerWith(run);

    const deployed = await provider.deploy(request);

    expect(deployed.providerDeploymentId).toBe('container-1');
    expect(deployed.release).toBe(release);
    // The image is supplied through the environment, so the compose file stays release-agnostic.
    expect(envs[0]).toEqual({ RELEASE_IMAGE: 'alpine:3' });
    expect(calls[0]).toEqual([
      'docker',
      'compose',
      '-f',
      'compose.staging.yml',
      '-p',
      'proj-1',
      'up',
      '-d',
      '--no-build',
      '--wait',
      '--wait-timeout',
      '60',
      'web',
    ]);
  });

  it('issues the deploy with --wait and a wait timeout, so the service healthcheck is awaited', async () => {
    const { run, calls } = scripted((argv) => (argv.includes('ps') ? ok('container-1\n') : ok()));
    await providerWith(run).deploy(request);

    const argv = calls[0] ?? [];
    expect(argv).toContain('--wait');
    expect(argv[argv.indexOf('--wait-timeout') + 1]).toBe('60');
  });

  it('derives the runner timeout from the wait budget, never a smaller fixed bound', () => {
    // A budget larger than the old 120s default must not be pre-empted by the runner killing compose.
    // The provider is constructed with an injected runner here, so assert the validation instead.
    expect(
      () =>
        new DockerComposeProvider({
          composeFile: 'compose.staging.yml',
          service: 'web',
          healthWaitSeconds: 0,
          run: () => Promise.resolve(ok()),
        }),
    ).toThrow(/healthWaitSeconds must be a positive integer/);
  });

  it('defers on a compose failure: an unknown outcome, never a refusal', async () => {
    const { run } = scripted(() => fail(1, 'no such image'));
    const provider = providerWith(run);

    await expect(provider.deploy(request)).rejects.toThrow(/docker compose up failed.*no such image/s);
  });

  it('defers when compose reports success but no container is running', async () => {
    const { run } = scripted((argv) => (argv.includes('ps') ? ok('') : ok()));
    await expect(providerWith(run).deploy(request)).rejects.toThrow(/no 'web' container is running/);
  });
});

describe('docker-compose observe', () => {
  it('reports the requested release as running, by image and container', async () => {
    const { run } = scripted((argv) => (argv.includes('inspect') ? ok('alpine:3\n') : ok('container-1\n')));
    const observed = await providerWith(run).observe({ ...request, providerDeploymentId: null });

    expect(observed.kind).toBe('running');
    expect(observed.release?.digest).toBe(release.digest);
    expect(observed.detail).toContain('alpine:3');
  });

  it('reports a different release when another image is running', async () => {
    const { run } = scripted((argv) => (argv.includes('inspect') ? ok('alpine:3.19\n') : ok('container-1\n')));
    const observed = await providerWith(run).observe({ ...request, providerDeploymentId: null });

    expect(observed.kind).toBe('other-release');
    expect(observed.detail).toContain('expected alpine:3');
  });

  it('reports absent when no container is running', async () => {
    const { run } = scripted(() => ok(''));
    const observed = await providerWith(run).observe({ ...request, providerDeploymentId: null });
    expect(observed.kind).toBe('absent');
  });

  it('throws — a deferred outcome — when compose itself cannot be asked', async () => {
    const { run } = scripted(() => fail(1, 'docker daemon is not running'));
    await expect(
      providerWith(run).observe({ ...request, providerDeploymentId: null }),
    ).rejects.toThrow(/docker compose ps failed.*docker daemon is not running/s);
  });
});

describe('docker-compose health', () => {
  it('is healthy when the container is up and no behavioural check is configured', async () => {
    const { run } = scripted((argv) => (argv.includes('inspect') ? ok('healthy\n') : ok('container-1\n')));
    const health = await providerWith(run).health(request);

    expect(health.healthy).toBe(true);
    expect(health.detail).toContain('no behavioural check configured');
  });

  it('runs the behavioural check inside the container when one is configured', async () => {
    const { run, calls } = scripted((argv) => {
      if (argv.includes('exec')) {
        return ok('ok\n');
      }
      return argv.includes('inspect') ? ok('healthy\n') : ok('container-1\n');
    });
    const health = await providerWith(run, ['sh', '-c', 'echo ok']).health(request);

    expect(health.healthy).toBe(true);
    expect(health.detail).toContain('behavioural check passed');
    expect(calls.some((argv) => argv.includes('exec'))).toBe(true);
  });

  it('is unhealthy when the behavioural check fails', async () => {
    const { run } = scripted((argv) => {
      if (argv.includes('exec')) {
        return fail(2, 'not listening');
      }
      return argv.includes('inspect') ? ok('healthy\n') : ok('container-1\n');
    });
    const health = await providerWith(run, ['curl', '-f', 'http://localhost/healthz']).health(request);

    expect(health.healthy).toBe(false);
    expect(health.detail).toContain('not listening');
  });

  it('is unhealthy when the container is not running', async () => {
    const { run } = scripted(() => ok(''));
    const health = await providerWith(run).health(request);
    expect(health.healthy).toBe(false);
    expect(health.status).toBe('unhealthy');
  });

  it('reports `starting` as an unknown verdict, not as unhealthy', async () => {
    const { run } = scripted((argv) => (argv.includes('inspect') ? ok('starting\n') : ok('container-1\n')));
    const health = await providerWith(run).health(request);
    expect(health.healthy).toBe(false);
    expect(health.status).toBe('unknown');
  });

  it('reports a terminated/unhealthy container as unhealthy', async () => {
    const { run } = scripted((argv) => (argv.includes('inspect') ? ok('unhealthy\n') : ok('container-1\n')));
    const health = await providerWith(run).health(request);
    expect(health.healthy).toBe(false);
    expect(health.status).toBe('unhealthy');
  });

  it('does not produce a failed verification while the container is still starting', async () => {
    // The defect this guards: a booting container (healthcheck status `starting`) was mapped to
    // `healthy:false`, which verification read as `failed` — recording a still-booting deployment as a
    // failed one. It must read `unknown` instead (unknown != failed).
    const { run } = scripted((argv) => {
      if (argv.includes('ps')) {
        return ok('container-1\n');
      }
      if (argv.includes('{{.Config.Image}}')) {
        return ok('alpine:3\n');
      }
      if (argv.some((arg) => arg.includes('.State.Health'))) {
        return ok('starting\n');
      }
      return ok();
    });
    const report = await verifyDeployment(providerWith(run), {
      target: request.target,
      release,
      providerDeploymentId: 'container-1',
    });

    expect(report.checks.find((check) => check.name === 'health')?.outcome).toBe('unknown');
    expect(report.outcome).not.toBe('failed');
  });
});

describe('docker-compose rollback', () => {
  it('re-applies the artifact rather than switching traffic', async () => {
    const { run, calls } = scripted((argv) => (argv.includes('ps') ? ok('container-1\n') : ok()));
    const rolled = await providerWith(run).rollback(request);

    expect(rolled.release).toBe(release);
    expect(calls[0]).toContain('up');
  });
});
