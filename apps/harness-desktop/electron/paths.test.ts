import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { PathGuard, assertInside, isInside } from './paths.js';

const roots: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'harness-studio-paths-'));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('path guard', () => {
  it('accepts a folder and its descendants only', () => {
    const root = tempDir();
    const inside = join(root, 'harness', 'systemprompt.md');
    const sibling = `${root}-other`;
    mkdirSync(join(root, 'harness'));
    writeFileSync(inside, 'ok');
    expect(isInside(root, inside)).toBe(true);
    expect(isInside(root, root)).toBe(true);
    expect(isInside(root, sibling)).toBe(false);
    expect(assertInside(root, inside)).toBe(inside);
    expect(() => assertInside(root, sibling)).toThrow(/outside/);
  });

  it('refuses traversal and a path outside every allowed root', () => {
    const root = tempDir();
    const other = tempDir();
    const guard = new PathGuard();
    guard.allow(root);
    expect(guard.resolve(join(root, 'harness', '..', 'file.md'))).toBe(join(root, 'file.md'));
    expect(() => guard.resolve(join(other, 'file.md'))).toThrow(/outside/);
    expect(guard.isAllowed(join(root, 'anything'))).toBe(true);
    expect(guard.isAllowed(join(other, 'anything'))).toBe(false);
  });

  it('allows the parent folder of a picked file', () => {
    const root = tempDir();
    const file = join(root, 'library.json');
    writeFileSync(file, '{}');
    const guard = new PathGuard();
    guard.allowFile(file);
    expect(guard.resolve(file)).toBe(file);
    expect(guard.resolve(join(root, 'another.json'))).toBe(join(root, 'another.json'));
  });

  it('resolves a write target whose parent is allowed but which does not exist yet', () => {
    const root = tempDir();
    const guard = new PathGuard();
    guard.allow(root);
    expect(guard.resolve(join(root, 'new-folder', 'output.md'))).toBe(join(root, 'new-folder', 'output.md'));
  });
});
