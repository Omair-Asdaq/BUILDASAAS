import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { CommandRunner } from './command.js';
import { DockerImageBuilder, ImageBuildFailed, ImageBuildIndeterminate } from './image-builder.js';

const DIGEST = 'a'.repeat(64);
const roots: string[] = [];

function root(): string {
  const dir = mkdtempSync(join(tmpdir(), 'buildasaas-image-'));
  roots.push(dir);
  return dir;
}

function fixture(): { root: string; workspace: string; dockerfile: string } {
  const base = root();
  const workspace = join(base, 'runs', 'run-1', 'workspace');
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, 'app.txt'), 'hello', 'utf8');
  const dockerfile = join(base, 'Dockerfile');
  writeFileSync(dockerfile, 'FROM scratch\nCOPY app.txt /app.txt\n', 'utf8');
  return { root: base, workspace, dockerfile };
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function runner(overrides: { buildExit?: number; inspectDigest?: string } = {}): {
  run: CommandRunner;
  calls: string[][];
} {
  const calls: string[][] = [];
  const run: CommandRunner = (argv) => {
    calls.push([...argv]);
    if (argv.includes('build')) {
      const iid = argv[argv.indexOf('--iidfile') + 1];
      if (iid !== undefined) writeFileSync(iid, `sha256:${DIGEST}`);
      return Promise.resolve({ exitCode: overrides.buildExit ?? 0, stdout: '', stderr: 'ok' });
    }
    if (argv.includes('inspect')) {
      return Promise.resolve({
        exitCode: 0,
        stdout: `sha256:${overrides.inspectDigest ?? DIGEST}\n`,
        stderr: '',
      });
    }
    return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' });
  };
  return { run, calls };
}

function builder(
  f: ReturnType<typeof fixture>,
  run: CommandRunner,
  dockerfile = f.dockerfile,
): DockerImageBuilder {
  return new DockerImageBuilder({
    guardRoot: f.root,
    dockerfile,
    contextRoot: join(f.root, 'build-context'),
    imageRepo: 'example/buildasaas',
    run,
  });
}

const request = (f: ReturnType<typeof fixture>) => ({
  runId: 'run-1',
  workspacePath: f.workspace,
  target: { projectId: 'proj-1', service: 'web', environment: 'staging' },
  verification: { accepted: true, independent: true, reference: 'build-hash' },
});

describe('DockerImageBuilder', () => {
  it('stages the workspace, builds with no build args, and returns the observed digest', async () => {
    const f = fixture();
    mkdirSync(join(f.workspace, 'node_modules'), { recursive: true });
    writeFileSync(join(f.workspace, 'node_modules', 'skip.txt'), 'skip', 'utf8');
    const fake = runner();
    const built = await builder(f, fake.run).build(request(f));

    expect(built.digest).toBe(DIGEST);
    expect(built.imageRef).toMatch(/^example\/buildasaas\/proj-1\/web:/);
    const buildCall = fake.calls.find((argv) => argv.includes('build'));
    expect(buildCall).toBeDefined();
    expect(buildCall).toContain('--network');
    expect(buildCall?.[buildCall.indexOf('--network') + 1]).toBe('none');
    expect(buildCall?.some((arg) => arg.startsWith('--build-arg'))).toBe(false);
    const context = buildCall?.[buildCall.length - 1];
    expect(context).toBeDefined();
    expect(() => readFileSync(join(context!, 'node_modules', 'skip.txt'))).toThrow();
    expect(readFileSync(join(context!, 'Dockerfile'), 'utf8')).toContain('FROM scratch');
  });

  it('refuses an unaccepted or non-independent review before any docker call', async () => {
    const f = fixture();
    const fake = runner();
    const instance = builder(f, fake.run);
    await expect(
      instance.build({
        ...request(f),
        verification: { accepted: false, independent: true, reference: 'x' },
      }),
    ).rejects.toBeInstanceOf(ImageBuildFailed);
    await expect(
      instance.build({
        ...request(f),
        verification: { accepted: true, independent: false, reference: 'x' },
      }),
    ).rejects.toBeInstanceOf(ImageBuildFailed);
    expect(fake.calls).toHaveLength(0);
  });

  it('refuses a Dockerfile inside the run workspace, and a workspace outside the guard root', async () => {
    const f = fixture();
    const inside = join(f.workspace, 'Dockerfile');
    writeFileSync(inside, 'FROM scratch\n', 'utf8');
    const fake = runner();
    await expect(builder(f, fake.run, inside).build(request(f))).rejects.toBeInstanceOf(
      ImageBuildFailed,
    );

    const outside = mkdtempSync(join(tmpdir(), 'buildasaas-image-outside-'));
    roots.push(outside);
    await expect(
      builder(f, fake.run).build({ ...request(f), workspacePath: outside }),
    ).rejects.toThrow(/escapes the workspace root/);
  });

  it('distinguishes a definite build failure from an indeterminate result', async () => {
    const f = fixture();
    await expect(
      builder(f, runner({ buildExit: 1 }).run).build(request(f)),
    ).rejects.toBeInstanceOf(ImageBuildFailed);

    await expect(
      builder(f, runner({ inspectDigest: 'b'.repeat(64) }).run).build(request(f)),
    ).rejects.toBeInstanceOf(ImageBuildIndeterminate);
  });
});
