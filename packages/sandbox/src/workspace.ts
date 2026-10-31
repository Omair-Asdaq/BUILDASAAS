import { cpSync, rmSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';

import { assertInsideRoot, realpathOfNearestExisting } from './paths.js';

export interface WorkspaceGuard {
  /** The only directory tree the sandbox may snapshot, restore or delete within. */
  root: string;
}

/**
 * `cpSync` copies symlinks as symlinks rather than following them: `dereference: false` (the default,
 * kept explicit) means a link inside the tree is never dereferenced out of it — otherwise a snapshot
 * could pull an outside file's contents into the root, and no later `rmSync` would remove it.
 * `verbatimSymlinks` stays false so a *relative* link still resolves to the same target in the copy.
 */
const COPY_OPTIONS = { dereference: false } as const;

/** Refuse a snapshot/restore where the source and destination are the same path. */
function assertDistinctPaths(source: string, destination: string, label: string): void {
  // `rmSync(destination)` followed by a copy of the same directory would delete the very tree it is
  // about to read — a catastrophic loss for a no-op the caller clearly did not intend.
  if (source === destination) {
    throw new Error(`${label}: source and destination must differ (${source})`);
  }
  const sourceReal = realpathOfNearestExisting(source);
  const destinationReal = realpathOfNearestExisting(destination);
  const contains = (parent: string, child: string): boolean => {
    const path = relative(parent, child);
    return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path));
  };
  if (contains(sourceReal, destinationReal) || contains(destinationReal, sourceReal)) {
    throw new Error(`${label}: source and destination must not overlap`);
  }
}

/**
 * Copies a workspace to a snapshot directory.
 *
 * Both paths are validated against the workspace root — an unvalidated `rmSync(recursive)` is a
 * catastrophic-delete bug, and AI-written code ships it constantly.
 */
export function snapshotWorkspace(workspace: string, snapshot: string, guard: WorkspaceGuard): void {
  const source = assertInsideRoot(workspace, guard.root, 'workspace');
  const destination = assertInsideRoot(snapshot, guard.root, 'snapshot');
  assertDistinctPaths(source, destination, 'snapshotWorkspace');
  rmSync(destination, { recursive: true, force: true });
  cpSync(source, destination, { recursive: true, ...COPY_OPTIONS });
}

/** Restores a workspace from a snapshot, reproducing the snapshotted state exactly. */
export function restoreWorkspace(snapshot: string, workspace: string, guard: WorkspaceGuard): void {
  const source = assertInsideRoot(snapshot, guard.root, 'snapshot');
  const destination = assertInsideRoot(workspace, guard.root, 'workspace');
  assertDistinctPaths(source, destination, 'restoreWorkspace');
  rmSync(destination, { recursive: true, force: true });
  cpSync(source, destination, { recursive: true, ...COPY_OPTIONS });
}
