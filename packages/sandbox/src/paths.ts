import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';

/** Paths that must never be handed to sandboxed code or recursively deleted. */
export const SENSITIVE_PATH = /(docker\.sock|\.ssh|\.aws|\.kube|\.gnupg|id_rsa|id_ed25519)/i;

/** Refuse multiply linked files without traversing symlinks. This is a non-atomic preflight. */
export function assertNoHardLinks(path: string): void {
  const info = lstatSync(path);
  if (!info.isDirectory() && info.nlink > 1) throw new Error(`sandbox workspace contains a hard link: ${path}`);
  if (!info.isDirectory()) return;
  for (const entry of readdirSync(path)) assertNoHardLinks(join(path, entry));
}

/**
 * Resolve `target` to its real path, tolerating components that do not exist yet: the deepest
 * existing ancestor is resolved with `realpathSync` and the missing tail is re-appended. This is
 * what closes the "symlinked parent directory" escape — `resolve()` alone is purely lexical.
 */
export function realpathOfNearestExisting(target: string): string {
  let current = resolve(target);
  const tail: string[] = [];
  for (;;) {
    try {
      const real = realpathSync(current);
      return tail.length === 0 ? real : join(real, ...tail.reverse());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
      const parent = dirname(current);
      if (parent === current) {
        return resolve(target);
      }
      tail.push(basename(current));
      current = parent;
    }
  }
}

function escapesRoot(realRoot: string, real: string): boolean {
  const rel = relative(realRoot, real);
  return rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

/**
 * Refuse a path unless it is absolute, resolves strictly *inside* `root`, is not a filesystem
 * root, is not a sensitive location, and is not a symlink — checking both the lexical path and its
 * real path, so a symlinked parent directory cannot smuggle a mount or a recursive delete out of the
 * root. Guards the two classic AI mistakes: recursive-deleting an unvalidated path, and
 * bind-mounting an arbitrary host path.
 */
export function assertInsideRoot(target: string, root: string, label: string): string {
  if (typeof target !== 'string' || target.trim().length === 0) {
    throw new Error(`${label} is required`);
  }
  if (!isAbsolute(target)) {
    throw new Error(`${label} must be an absolute path: ${target}`);
  }

  const resolvedRoot = resolve(root);
  const resolved = resolve(target);

  if (resolved === resolvedRoot) {
    throw new Error(`${label} must not be the workspace root itself: ${target}`);
  }
  if (resolved === parse(resolved).root) {
    throw new Error(`${label} must not be a filesystem root: ${target}`);
  }

  const rel = relative(resolvedRoot, resolved);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`${label} escapes the workspace root: ${target}`);
  }
  if (SENSITIVE_PATH.test(resolved)) {
    throw new Error(`${label} points at a sensitive location: ${target}`);
  }

  try {
    if (lstatSync(resolved).isSymbolicLink()) {
      throw new Error(`${label} must not be a symlink: ${target}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }

  const realRoot = realpathOfNearestExisting(resolvedRoot);
  const real = realpathOfNearestExisting(resolved);
  if (escapesRoot(realRoot, real)) {
    throw new Error(`${label} escapes the workspace root: ${target}`);
  }
  if (SENSITIVE_PATH.test(real)) {
    throw new Error(`${label} points at a sensitive location: ${target}`);
  }

  return resolved;
}

/** Also reject linked components below the guard root, even when they resolve inside it. */
export function assertUnlinkedInsideRoot(target: string, root: string, label: string): string {
  const checked = assertInsideRoot(target, root, label);
  let current = resolve(root);
  for (const segment of relative(current, checked).split(sep)) {
    current = join(current, segment);
    try {
      if (lstatSync(current).isSymbolicLink()) {
        throw new Error(`${label} has a symlinked path component: ${current}`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return checked;
}
