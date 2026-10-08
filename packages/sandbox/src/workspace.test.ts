import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { assertInsideRoot, restoreWorkspace, snapshotWorkspace } from './index.js';

const root = mkdtempSync(join(tmpdir(), 'buildasaas-ws-'));
const guard = { root };

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('workspace snapshot/restore', () => {
  it('restores a workspace to its snapshotted state', () => {
    const workspace = join(root, 'ws');
    const snapshot = join(root, 'snap');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, 'keep.txt'), 'original');

    snapshotWorkspace(workspace, snapshot, guard);

    // Simulate untrusted work corrupting the workspace.
    rmSync(join(workspace, 'keep.txt'));
    writeFileSync(join(workspace, 'extra.txt'), 'junk');

    restoreWorkspace(snapshot, workspace, guard);

    expect(readFileSync(join(workspace, 'keep.txt'), 'utf8')).toBe('original');
    expect(existsSync(join(workspace, 'extra.txt'))).toBe(false);
  });
});

describe('path guard (catastrophic-delete defense)', () => {
  it('rejects the workspace root itself', () => {
    expect(() => assertInsideRoot(root, root, 'workspace')).toThrow(/must not be the workspace root/);
  });

  it('rejects a filesystem root', () => {
    expect(() => assertInsideRoot('/', root, 'workspace')).toThrow();
  });

  it('rejects traversal outside the root', () => {
    expect(() => assertInsideRoot(join(root, '..', 'evil'), root, 'workspace')).toThrow(/escapes the workspace root/);
  });

  it('rejects a relative path', () => {
    expect(() => assertInsideRoot('relative/path', root, 'workspace')).toThrow(/absolute path/);
  });

  it('rejects sensitive locations', () => {
    expect(() => assertInsideRoot(join(root, 'docker.sock'), root, 'workspace')).toThrow(/sensitive location/);
  });

  it('rejects a symlink', () => {
    const outside = mkdtempSync(join(tmpdir(), 'buildasaas-outside-'));
    const link = join(root, 'link');
    let created = false;
    try {
      symlinkSync(outside, link, 'dir');
      created = true;
    } catch {
      created = false; // symlink creation can require privileges (e.g. Windows without dev mode)
    }
    if (created) {
      expect(() => assertInsideRoot(link, root, 'workspace')).toThrow(/symlink/);
    }
    rmSync(outside, { recursive: true, force: true });
  });

  it('accepts a directory strictly inside the root', () => {
    const inside = join(root, 'inside');
    mkdirSync(inside, { recursive: true });
    expect(assertInsideRoot(inside, root, 'workspace')).toBe(inside);
  });
});
