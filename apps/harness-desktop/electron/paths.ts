import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

/** The real path when it exists; the resolved path otherwise (a write target may not exist yet). */
export function canonical(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync.native(absolute);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && (error as NodeJS.ErrnoException).code !== 'ENOTDIR') throw error;
    const parent = dirname(absolute);
    if (parent === absolute) return absolute;
    return join(canonical(parent), basename(absolute));
  }
}

/** Whether `target` is `root` or sits below it, after resolving symlinks on both. */
export function isInside(root: string, target: string): boolean {
  const from = canonical(root);
  const to = canonical(target);
  const rel = relative(from, to);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Refuse a path that leaves the root; the error names both so a caller can show it. */
export function assertInside(root: string, target: string): string {
  const resolved = resolve(target);
  if (!isInside(root, resolved)) {
    throw new Error(`path is outside the allowed folder: ${resolved}`);
  }
  return resolved;
}

/**
 * The folders this process may read or write. A folder is added only by the app itself (the repository
 * root) or by a directory/file picker the user operated. A path outside every root is refused, so a
 * malicious renderer cannot ask the main process to read an arbitrary file.
 */
export class PathGuard {
  private readonly roots = new Set<string>();

  allow(root: string): void {
    this.roots.add(canonical(root));
  }

  allowFile(file: string): void {
    this.allow(dirname(file));
  }

  rootsList(): string[] {
    return [...this.roots].sort();
  }

  isAllowed(target: string): boolean {
    return [...this.roots].some((root) => isInside(root, target));
  }

  resolve(target: string): string {
    const resolved = resolve(target);
    if (!this.isAllowed(resolved)) {
      throw new Error(`path is outside the folders this app may read: ${resolved}`);
    }
    return resolved;
  }
}
