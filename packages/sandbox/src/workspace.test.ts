import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { assertInsideRoot, restoreWorkspace, snapshotWorkspace } from './index.js';

const root = mkdtempSync(join(tmpdir(), 'buildasaas-ws-'));
const guard = { root };

/**
 * Symlink creation needs privileges (Windows without developer mode throws). Probe once so the
 * symlink-rejection test is reported as skipped where it cannot run, rather than silently passing.
 */
const symlinksSupported = ((): boolean => {
  const probe = mkdtempSync(join(tmpdir(), 'buildasaas-symprobe-'));
  try {
    symlinkSync(probe, join(probe, 'link'), 'dir');
    return true;
  } catch {
    return false;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

const directoryLinksSupported = ((): boolean => {
  const probe = mkdtempSync(join(tmpdir(), 'buildasaas-dirlink-'));
  try {
    symlinkSync(probe, join(probe, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  } catch {
    return false;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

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

  it('refuses a snapshot/restore whose source and destination are the same path', () => {
    const same = join(root, 'same');
    mkdirSync(same, { recursive: true });
    // A no-op that would delete the tree it is about to read must be rejected, not performed.
    expect(() => snapshotWorkspace(same, same, guard)).toThrow(/must differ/);
    expect(() => restoreWorkspace(same, same, guard)).toThrow(/must differ/);
  });

  it('refuses overlapping snapshot paths before deleting either tree', () => {
    const parent = join(root, 'snapshot-overlap');
    const child = join(parent, 'workspace');
    mkdirSync(child, { recursive: true });
    writeFileSync(join(child, 'keep.txt'), 'preserve');

    expect(() => snapshotWorkspace(child, parent, guard)).toThrow(/source and destination must not overlap/i);
    expect(readFileSync(join(child, 'keep.txt'), 'utf8')).toBe('preserve');
    expect(() => snapshotWorkspace(parent, child, guard)).toThrow(/source and destination must not overlap/i);
    expect(readFileSync(join(child, 'keep.txt'), 'utf8')).toBe('preserve');
  });

  it('refuses overlapping restore paths before deleting either tree', () => {
    const parent = join(root, 'restore-overlap');
    const child = join(parent, 'snapshot');
    mkdirSync(child, { recursive: true });
    writeFileSync(join(child, 'keep.txt'), 'preserve');

    expect(() => restoreWorkspace(child, parent, guard)).toThrow(/source and destination must not overlap/i);
    expect(readFileSync(join(child, 'keep.txt'), 'utf8')).toBe('preserve');
    expect(() => restoreWorkspace(parent, child, guard)).toThrow(/source and destination must not overlap/i);
    expect(readFileSync(join(child, 'keep.txt'), 'utf8')).toBe('preserve');
  });

  (directoryLinksSupported ? it : it.skip)('detects overlapping paths hidden behind an in-root directory link', () => {
    const parent = join(root, 'canonical-parent');
    const alias = join(root, 'canonical-alias');
    mkdirSync(join(parent, 'child'), { recursive: true });
    writeFileSync(join(parent, 'child', 'keep.txt'), 'preserve');
    symlinkSync(parent, alias, process.platform === 'win32' ? 'junction' : 'dir');

    expect(() => snapshotWorkspace(parent, join(alias, 'child'), guard)).toThrow(/source and destination must not overlap/i);
    expect(readFileSync(join(parent, 'child', 'keep.txt'), 'utf8')).toBe('preserve');
  });

  it('allows distinct sibling directories with a common name prefix', () => {
    const workspace = join(root, 'prefix');
    const snapshot = join(root, 'prefix-copy');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, 'keep.txt'), 'preserve');
    snapshotWorkspace(workspace, snapshot, guard);
    expect(readFileSync(join(snapshot, 'keep.txt'), 'utf8')).toBe('preserve');
  });

  it('rejects an absent destination nested inside the source', () => {
    const workspace = join(root, 'nested-missing');
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, 'keep.txt'), 'preserve');
    expect(() => snapshotWorkspace(workspace, join(workspace, 'new', 'snapshot'), guard))
      .toThrow(/source and destination must not overlap/i);
    expect(readFileSync(join(workspace, 'keep.txt'), 'utf8')).toBe('preserve');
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

  (symlinksSupported ? it : it.skip)('rejects a symlink', () => {
    const outside = mkdtempSync(join(tmpdir(), 'buildasaas-outside-'));
    const link = join(root, 'link');
    try {
      symlinkSync(outside, link, 'dir');
      expect(() => assertInsideRoot(link, root, 'workspace')).toThrow(/symlink/);
    } finally {
      rmSync(outside, { recursive: true, force: true });
      rmSync(link, { force: true });
    }
  });

  it('accepts a directory strictly inside the root', () => {
    const inside = join(root, 'inside');
    mkdirSync(inside, { recursive: true });
    expect(assertInsideRoot(inside, root, 'workspace')).toBe(inside);
  });
});
