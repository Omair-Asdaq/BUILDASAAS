import { GitError } from './errors.js';

/** A repository path: `/`-separated, relative, no empty, `.` or `..` segments, nothing under `.git`. */
export function normalizePath(path: string): string {
  const cleaned = path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  const segments = cleaned.split('/');
  if (cleaned === '' || cleaned.startsWith('/') || segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new GitError('invalid_path', `'${path}' is not a path inside the repository`);
  }
  if (segments[0] === '.git') {
    throw new GitError('invalid_path', `'${path}' is inside .git`);
  }
  return cleaned;
}

export function dirname(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

export function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** Whether `path` is `dir` or lies under it (`''` is the top). */
export function isUnder(path: string, dir: string): boolean {
  return dir === '' || path === dir || path.startsWith(`${dir}/`);
}

/** Byte-wise path order, the order trees and the index keep. */
export function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
