import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';

import { assertInsideRoot, restoreWorkspace, snapshotWorkspace } from '@buildasaas/sandbox';
import type { WorkspaceGuard } from '@buildasaas/sandbox';

import type { WorkspacePort } from './agent-path.js';

/** A filesystem workspace: the only host path exposed, and every write inside it. */
export class FileWorkspace implements WorkspacePort {
  constructor(
    private readonly workspace: string,
    private readonly snapshotDir: string,
    private readonly guard: WorkspaceGuard,
  ) {}

  private workspaceChecked = false;

  private pathOf(path: string): string {
    // The workspace never changes, so its own containment in the guard root is checked once.
    if (!this.workspaceChecked) {
      assertInsideRoot(this.workspace, this.guard.root, 'workspace');
      this.workspaceChecked = true;
    }
    // Checked against the run's own workspace, not just the guard root: a model-supplied
    // `../other-run/x` would otherwise land in a sibling directory that is still inside the root. The
    // nearest-existing-ancestor realpath check also catches a symlinked intermediate directory.
    return assertInsideRoot(join(this.workspace, path), this.workspace, 'file');
  }

  private walk(dir: string, found: string[]): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const child = join(dir, entry.name);
      if (entry.isDirectory() && (entry.name === 'node_modules' || entry.name === '.git')) {
        // Installed packages and version-control internals, not the candidate's work: kept out of the
        // reviewer's diff, the baseline and every prompt's repository context. `.git` was walked until
        // 2026-10-19, so a workspace that was a git checkout spent its context budget on object files.
        // The coder cannot write either (`isProtectedPath`), so nothing of its own is hidden.
        continue;
      }
      if (entry.isDirectory()) {
        this.walk(child, found);
      } else if (entry.isFile()) {
        found.push(relative(this.workspace, child).split(sep).join('/'));
      }
      // Symlinks are intentionally excluded: `Dirent.isFile()`/`isDirectory()` are false for them
      // (neither follows the link), so a symlink is neither walked nor listed. Following one would let
      // a link inside the workspace point outside it, which is exactly what the guard root forbids.
    }
  }

  list(): Promise<string[]> {
    if (!existsSync(this.workspace) || !statSync(this.workspace).isDirectory()) {
      return Promise.resolve([]);
    }
    const found: string[] = [];
    this.walk(this.workspace, found);
    return Promise.resolve(found.sort());
  }

  read(path: string): Promise<string | null> {
    const target = this.pathOf(path);
    // `existsSync` is true for a directory too, and `readFileSync` on one throws `EISDIR`. A path that
    // is not a regular file has no content to read, so it reads as absent rather than throwing — the
    // same shape a missing file already has.
    return Promise.resolve(
      existsSync(target) && statSync(target).isFile() ? readFileSync(target, 'utf8') : null,
    );
  }

  write(path: string, content: string): Promise<void> {
    const target = this.pathOf(path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
    return Promise.resolve();
  }

  snapshot(): Promise<void> {
    snapshotWorkspace(this.workspace, this.snapshotDir, this.guard);
    return Promise.resolve();
  }

  restore(): Promise<void> {
    restoreWorkspace(this.snapshotDir, this.workspace, this.guard);
    return Promise.resolve();
  }
}
