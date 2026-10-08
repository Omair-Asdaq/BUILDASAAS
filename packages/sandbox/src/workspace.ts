import { cpSync, rmSync } from 'node:fs';

import { assertInsideRoot } from './paths.js';

export interface WorkspaceGuard {
  /** The only directory tree the sandbox may snapshot, restore or delete within. */
  root: string;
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
  rmSync(destination, { recursive: true, force: true });
  cpSync(source, destination, { recursive: true });
}

/** Restores a workspace from a snapshot, reproducing the snapshotted state exactly. */
export function restoreWorkspace(snapshot: string, workspace: string, guard: WorkspaceGuard): void {
  const source = assertInsideRoot(snapshot, guard.root, 'snapshot');
  const destination = assertInsideRoot(workspace, guard.root, 'workspace');
  rmSync(destination, { recursive: true, force: true });
  cpSync(source, destination, { recursive: true });
}
