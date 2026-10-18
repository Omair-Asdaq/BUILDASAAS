import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { DEFAULT_NODE_DOCKERFILE, DockerImageBuilder, imageTag } from './image-builder.js';
import type { CommandResult } from './command.js';

const ID = 'a'.repeat(64);
const dirs: string[] = [];
const workspace = (files: Record<string, string> = {}): string => {
  const dir = mkdtempSync(join(tmpdir(), 'image-builder-'));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content, 'utf8');
  }
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A Docker that records each command, answers the build with `build`, and inspects to `id`. */
function fakeDocker(build: CommandResult = { exitCode: 0, stdout: '', stderr: '' }, id = `sha256:${ID}`) {
  const calls: string[][] = [];
  const dockerfiles: string[] = [];
  const run = (argv: readonly string[]): Promise<CommandResult> => {
    calls.push([...argv]);
    if (argv[1] === 'build') {
      dockerfiles.push(readFileSync(argv[argv.indexOf('-f') + 1] ?? '', 'utf8'));
      return Promise.resolve(build);
    }
    return Promise.resolve({ exitCode: 0, stdout: `${id}\n`, stderr: '' });
  };
  return { calls, dockerfiles, run };
}

describe('building an image from a workspace', () => {
  it('builds offline with the default Dockerfile outside the workspace, and reports the image id as the digest', async () => {
    const dir = workspace({ 'package.json': '{"scripts":{"start":"node index.js"}}' });
    const docker = fakeDocker();
    const built = await new DockerImageBuilder({ run: docker.run }).build({ contextDir: dir, tag: 'buildasaas/app:run-1' });

    expect(built).toEqual({
      reference: 'buildasaas/app:run-1',
      digest: ID,
      dockerfile: 'configured',
      pushed: false,
    });
    const build = docker.calls[0] ?? [];
    expect(build.slice(0, 6)).toEqual(['docker', 'build', '--network', 'none', '-t', 'buildasaas/app:run-1']);
    expect(build.at(-1)).toBe(dir);
    // The Dockerfile it wrote is not in the reviewed tree.
    expect(build[build.indexOf('-f') + 1]?.startsWith(dir)).toBe(false);
    expect(docker.dockerfiles[0]).toBe(DEFAULT_NODE_DOCKERFILE);
    expect(docker.calls[1]).toEqual(['docker', 'image', 'inspect', '--format', '{{.Id}}', 'buildasaas/app:run-1']);
    // Not asked to push, it never touches a registry.
    expect(docker.calls).toHaveLength(2);
  });

  it('pushes the image to its registry when asked, after it is built and named', async () => {
    const docker = fakeDocker();
    const built = await new DockerImageBuilder({ run: docker.run }).build({
      contextDir: workspace(),
      tag: 'registry.local/app:run-2',
      push: true,
    });
    expect(built.pushed).toBe(true);
    expect(docker.calls.map((call) => call[1])).toEqual(['build', 'image', 'push']);
    expect(docker.calls[2]).toEqual(['docker', 'push', 'registry.local/app:run-2']);

    const refused = (argv: readonly string[]): Promise<CommandResult> =>
      argv[1] === 'push'
        ? Promise.resolve({ exitCode: 1, stdout: '', stderr: 'denied: requested access to the resource is denied\n' })
        : docker.run(argv);
    await expect(
      new DockerImageBuilder({ run: refused }).build({ contextDir: workspace(), tag: 'registry.local/app:x', push: true }),
    ).rejects.toThrow('docker push failed (exit 1): denied: requested access to the resource is denied');
  });

  it("uses the workspace's own Dockerfile, or the configured one", async () => {
    const own = workspace({ Dockerfile: 'FROM scratch\n' });
    const docker = fakeDocker();
    const built = await new DockerImageBuilder({ run: docker.run }).build({ contextDir: own, tag: 'a/b:c' });
    expect(built.dockerfile).toBe('workspace');
    expect(docker.dockerfiles[0]).toBe('FROM scratch\n');

    const configured = fakeDocker();
    await new DockerImageBuilder({ run: configured.run }).build({
      contextDir: workspace(),
      tag: 'a/b:c',
      dockerfile: 'FROM node:22\nCMD ["node","server.js"]\n',
    });
    expect(configured.dockerfiles[0]).toBe('FROM node:22\nCMD ["node","server.js"]\n');
  });

  it('fails with the build’s own last line, and refuses an inspect that names no image', async () => {
    const failing = fakeDocker({ exitCode: 1, stdout: '', stderr: 'step 3\nnpm ERR! network unreachable\n' });
    await expect(
      new DockerImageBuilder({ run: failing.run }).build({ contextDir: workspace(), tag: 'a/b:c' }),
    ).rejects.toThrow('docker build failed (exit 1): npm ERR! network unreachable');

    const unnamed = fakeDocker(undefined, 'not-an-id');
    await expect(
      new DockerImageBuilder({ run: unnamed.run }).build({ contextDir: workspace(), tag: 'a/b:c' }),
    ).rejects.toThrow(/did not name the built image/);

    await expect(
      new DockerImageBuilder({ run: fakeDocker().run }).build({ contextDir: join(tmpdir(), 'no-such-dir-xyz'), tag: 'a/b:c' }),
    ).rejects.toThrow(/does not exist/);
  });

  it('makes a valid tag from a run id, and refuses an invalid repository', () => {
    expect(imageTag('BuildASaaS/App', 'build-run-1:Δ/x')).toBe('buildasaas/app:build-run-1---x');
    expect(imageTag('registry.local/app', '...')).toBe('registry.local/app:latest');
    expect(imageTag('app', 'r'.repeat(200)).length).toBe('app:'.length + 128);
    expect(() => imageTag('App With Spaces', 'x')).toThrow(/not a valid repository name/);
  });
});
