import { GitError } from '../errors.js';
import { diffFiles } from '../diff/tree-diff.js';
import { normalizePath } from '../paths.js';
import { sameVersion } from '../objects/types.js';
import type { FileVersion } from '../objects/types.js';
import { hasLocalChange, worktreeVersion, writeVersion } from './files.js';
import type { Repository } from './repository.js';
import { createBranch } from './branches.js';
import { endOperation, operationInProgress, restoreHead } from '../merge/apply.js';

/**
 * Moves the index and the working tree from one set of files to another. Only the paths that differ
 * between the two change; local changes to other paths stay. A path that differs and has uncommitted
 * changes, or an untracked file where a file would be written, refuses the move unless `force`.
 */
export function switchFiles(repo: Repository, from: ReadonlyMap<string, FileVersion>, to: ReadonlyMap<string, FileVersion>, force = false): void {
  const changes = diffFiles(from, to);
  if (!force) {
    const head = repo.headFiles();
    const blocked = changes.filter(
      (change) =>
        hasLocalChange(repo, change.path, head) ||
        (!repo.index.has(change.path) && repo.worktree.exists(change.path) && !sameVersion(worktreeVersion(repo, change.path), change.new)),
    );
    if (blocked.length > 0) {
      throw new GitError('would_overwrite', `local changes to ${blocked.map((change) => change.path).join(', ')} would be overwritten`);
    }
  }
  for (const change of changes.filter((c) => c.new === undefined)) {
    repo.index.remove(change.path);
    repo.worktree.remove(change.path);
  }
  for (const change of changes.filter((c) => c.new !== undefined)) {
    repo.index.set(change.path, change.new as FileVersion);
    writeVersion(repo, change.path, change.new as FileVersion);
  }
}

export interface CheckoutOptions {
  /** Create the branch first, at HEAD (`-b`). */
  readonly create?: boolean;
  /** Throw away local changes in the way. */
  readonly force?: boolean;
}

/** Switches to a branch, or detaches HEAD at any other revision. */
export function checkout(repo: Repository, target: string, options: CheckoutOptions = {}): void {
  if (operationInProgress(repo) !== null) {
    if (options.force !== true) {
      throw new GitError('merge_in_progress', 'a merge or cherry-pick is in progress; finish it, abort it, or force the checkout');
    }
    restoreHead(repo);
    endOperation(repo);
  }
  const from = repo.currentBranch() ?? repo.head()?.slice(0, 7) ?? 'nothing';
  if (options.create === true) {
    if (repo.head() === undefined) {
      repo.refs.attachHead(target, `checkout: moving from ${from} to ${target}`);
      return;
    }
    createBranch(repo, target, 'HEAD');
  }
  const branchId = repo.refs.get(`refs/heads/${target}`);
  const id = branchId ?? repo.resolveCommit(target);
  switchFiles(repo, repo.headFiles(), repo.filesOf(id), options.force === true);
  if (branchId !== undefined) {
    repo.refs.attachHead(target, `checkout: moving from ${from} to ${target}`);
  } else {
    repo.refs.detachHead(id, `checkout: moving from ${from} to ${target}`);
  }
}

/** Restores files in the working tree from the index, or from a revision (into the index too). */
export function checkoutPaths(repo: Repository, paths: readonly string[], rev?: string): void {
  const files = rev === undefined ? repo.index.files() : repo.filesOf(repo.resolveCommit(rev));
  for (const raw of paths) {
    const path = normalizePath(raw);
    const matched = [...files.keys()].filter((candidate) => candidate === path || candidate.startsWith(`${path}/`));
    if (matched.length === 0) {
      throw new GitError('invalid_path', `pathspec '${raw}' did not match any file known to git`);
    }
    for (const file of matched) {
      const version = files.get(file) as FileVersion;
      if (rev !== undefined) {
        repo.index.set(file, version);
      }
      writeVersion(repo, file, version);
    }
  }
}
