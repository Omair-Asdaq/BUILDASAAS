import { lstatSync } from 'node:fs';
import { isAbsolute, parse, relative, resolve } from 'node:path';

/** Paths that must never be handed to sandboxed code or recursively deleted. */
export const SENSITIVE_PATH = /(docker\.sock|\.ssh|\.aws|\.kube|\.gnupg|id_rsa|id_ed25519)/i;

/**
 * Refuse a path unless it is absolute, resolves strictly *inside* `root`, is not a filesystem
 * root, is not a sensitive location, and is not a symlink. Guards the two classic AI mistakes:
 * recursive-deleting an unvalidated path, and bind-mounting an arbitrary host path.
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
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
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

  return resolved;
}
