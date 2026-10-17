import { GitError } from '../errors.js';
import { sameVersion } from '../objects/types.js';
import type { FileVersion } from '../objects/types.js';
import { normalizePath } from '../paths.js';
import { hasLocalChange, writeVersion } from '../repo/files.js';
import type { Repository } from '../repo/repository.js';
import type { ConflictStyle } from './lines.js';
import type { TreeMerge } from './trees.js';

export type Operation = 'merge' | 'cherry-pick';

export function operationInProgress(repo: Repository): Operation | null {
  if (repo.refs.get('MERGE_HEAD') !== undefined) {
    return 'merge';
  }
  return repo.refs.get('CHERRY_PICK_HEAD') !== undefined ? 'cherry-pick' : null;
}

export function assertNoOperation(repo: Repository): void {
  const operation = operationInProgress(repo);
  if (operation !== null) {
    throw new GitError('merge_in_progress', `a ${operation} is in progress; finish it or abort it first`);
  }
}

export function conflictStyle(repo: Repository): ConflictStyle {
  return repo.config.get('merge.conflictStyle')?.toLowerCase() === 'diff3' ? 'diff3' : 'merge';
}

export function endOperation(repo: Repository): void {
  repo.refs.delete('MERGE_HEAD', 'end of merge');
  repo.refs.delete('CHERRY_PICK_HEAD', 'end of cherry-pick');
  repo.mergeMessage = null;
}

/**
 * Writes a tree merge into the index and the working tree: clean paths staged and written, conflicted
 * ones put in conflict with their working-tree text. Refuses, changing nothing, when a path it would
 * change has local changes or an untracked file is in the way.
 */
export function applyTreeMerge(repo: Repository, head: ReadonlyMap<string, FileVersion>, result: TreeMerge): void {
  const conflicts = new Map(result.conflicts.map((conflict) => [conflict.path, conflict]));
  const touched = [...new Set([...head.keys(), ...result.files.keys(), ...conflicts.keys()])].filter(
    (path) => conflicts.has(path) || !sameVersion(head.get(path), result.files.get(path)),
  );
  const blocked = touched.filter((path) => hasLocalChange(repo, path, head) || (!repo.index.has(path) && !head.has(path) && repo.worktree.exists(path)));
  if (blocked.length > 0) {
    throw new GitError('would_overwrite', `local changes to ${blocked.join(', ')} would be overwritten by the merge`);
  }
  const removed = touched.filter((path) => !conflicts.has(path) && !result.files.has(path));
  for (const path of removed) {
    repo.index.remove(path);
    repo.worktree.remove(path);
  }
  for (const path of touched.filter((candidate) => !removed.includes(candidate))) {
    const conflict = conflicts.get(path);
    if (conflict !== undefined) {
      repo.index.setConflict(path, { base: conflict.base, ours: conflict.ours, theirs: conflict.theirs });
      writeVersion(repo, path, conflict.working);
    } else {
      const version = result.files.get(path) as FileVersion;
      repo.index.set(path, version);
      writeVersion(repo, path, version);
    }
  }
}

/** Puts HEAD's files back in the index and the working tree for every tracked path; untracked files stay. */
export function restoreHead(repo: Repository): void {
  const head = repo.headFiles();
  for (const path of new Set([...repo.index.paths(), ...head.keys()])) {
    const version = head.get(path);
    if (version === undefined) {
      repo.index.remove(path);
      repo.worktree.remove(path);
    } else {
      repo.index.set(path, version);
      writeVersion(repo, path, version);
    }
  }
  repo.index.clearConflicts();
}

export function abortOperation(repo: Repository, operation: Operation): void {
  if (operationInProgress(repo) !== operation) {
    throw new GitError('no_merge', `there is no ${operation} to abort`);
  }
  restoreHead(repo);
  endOperation(repo);
}

/** Writes our or their version of a conflicted path to the working tree (it stays in conflict). */
export function checkoutStage(repo: Repository, path: string, side: 'ours' | 'theirs'): void {
  const clean = normalizePath(path);
  const stages = repo.index.stages(clean);
  if (stages === undefined) {
    throw new GitError('invalid_path', `${clean} is not in conflict`);
  }
  const version = side === 'ours' ? stages.ours : stages.theirs;
  if (version === undefined) {
    throw new GitError('invalid_path', `${clean} does not have ${side === 'ours' ? 'our' : 'their'} version`);
  }
  writeVersion(repo, clean, version);
}
