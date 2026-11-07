import { createHash } from 'node:crypto';
import { lstatSync, readdirSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import type { WorkspaceFile } from '../shared/ipc.js';
import { assertInside } from './paths.js';

const RUN_SEGMENT_PREFIX_MAX = 40;

/** The same injective segment the worker uses, so the desktop app reads the run the worker wrote. */
export function runWorkspaceSegment(runId: string): string {
  const safe = runId.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+$/, '');
  const prefix = safe === '' ? 'run' : safe.slice(0, RUN_SEGMENT_PREFIX_MAX);
  const digest = createHash('sha256').update(runId).digest('hex').slice(0, 16);
  return `${prefix}-${digest}`;
}

export function runRootFor(projectRoot: string, runId: string): string {
  return join(projectRoot, '.buildasaas', 'runs', runWorkspaceSegment(runId));
}

export function workspaceFor(projectRoot: string, runId: string): string {
  return join(runRootFor(projectRoot, runId), 'workspace');
}

export function artifactsFor(projectRoot: string, runId: string): string {
  return join(runRootFor(projectRoot, runId), 'artifacts.jsonl');
}

/** A path under a root, refused rather than normalized if it escapes. */
export function inside(root: string, candidate: string): string {
  const base = resolve(root);
  const target = resolve(candidate);
  const rel = relative(base, target);
  if (rel !== '' && (rel.startsWith('..') || isAbsolute(rel))) {
    throw new Error(`path is outside ${base}: ${target}`);
  }
  return assertInside(root, target);
}

/** A workspace path without a leading separator or traversal segment. */
export function workspaceRelative(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/^\/+/, '');
  if (normalized.split('/').some((segment) => segment === '..' || segment === '')) {
    throw new Error(`invalid workspace path: ${path}`);
  }
  return normalized;
}

/** Files under a workspace, bounded so a generated tree cannot freeze the UI. */
export function listWorkspaceFiles(workspace: string, cap = 4_000, strict = false): WorkspaceFile[] {
  const files: WorkspaceFile[] = [];
  const walk = (directory: string): void => {
    if (files.length >= cap) {
      return;
    }
    let entries: string[];
    try {
      entries = readdirSync(directory).sort();
    } catch (error) {
      if (strict) throw error;
      return;
    }
    for (const name of entries) {
      if (name === '.buildasaas' || name === '.git' || name === 'node_modules') {
        continue;
      }
      const absolute = join(directory, name);
      let stat;
      try {
        inside(workspace, absolute);
        stat = lstatSync(absolute);
        if (stat.isSymbolicLink()) throw new Error(`workspace links cannot be promoted or read: ${absolute}`);
      } catch (error) {
        if (strict) throw error;
        continue;
      }
      if (stat.isDirectory()) {
        walk(absolute);
      } else if (stat.isFile()) {
        files.push({
          path: relative(workspace, absolute).split(sep).join('/'),
          bytes: stat.size,
        });
      }
      if (files.length >= cap) {
        return;
      }
    }
  };
  walk(workspace);
  return files.sort((left, right) => left.path.localeCompare(right.path));
}
