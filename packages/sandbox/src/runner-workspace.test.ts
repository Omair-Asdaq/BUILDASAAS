import { existsSync, linkSync, mkdirSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: spawnMock }));
import { DockerSandboxRunner } from './runner.js';

afterEach(() => { spawnMock.mockReset(); });

it('refuses to launch Docker with a hard link to another file', async () => {
  const root = mkdtempSync(join(tmpdir(), 'buildasaas-mount-hardlink-'));
  const workspace = join(root, 'workspace');
  const outside = join(root, 'outside.txt');
  const linked = join(workspace, 'linked.txt');
  try {
    mkdirSync(workspace);
    writeFileSync(outside, 'fixture');
    linkSync(outside, linked);
    const runner = new DockerSandboxRunner({ workspaceRoot: root });
    await expect(runner.run({ image: 'alpine:3', command: ['true'], workspace })).rejects.toThrow(/hard link/);
    expect(spawnMock).not.toHaveBeenCalled();
  } finally {
    if (existsSync(linked)) unlinkSync(linked);
    if (existsSync(outside)) unlinkSync(outside);
    if (existsSync(workspace)) rmdirSync(workspace);
    rmdirSync(root);
  }
});

it('launches Docker for a regular workspace', async () => {
  const root = mkdtempSync(join(tmpdir(), 'buildasaas-mount-regular-'));
  const workspace = join(root, 'workspace');
  const file = join(workspace, 'file.txt');
  try {
    mkdirSync(workspace);
    writeFileSync(file, 'fixture');
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    spawnMock.mockReturnValue(child);
    const result = new DockerSandboxRunner({ workspaceRoot: root }).run({
      image: 'alpine:3', command: ['true'], workspace,
    });
    expect(spawnMock).toHaveBeenCalledTimes(1);
    child.emit('close', 0);
    await expect(result).resolves.toMatchObject({ exitCode: 0, timedOut: false });
  } finally {
    if (existsSync(file)) unlinkSync(file);
    if (existsSync(workspace)) rmdirSync(workspace);
    rmdirSync(root);
  }
});
