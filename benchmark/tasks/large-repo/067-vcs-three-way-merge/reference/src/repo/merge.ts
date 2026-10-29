import { GitError } from '../errors.js';
import { isAncestor } from '../history/graph.js';
import { abortOperation, applyTreeMerge, assertNoOperation, conflictStyle } from '../merge/apply.js';
import { mergeBaseFiles } from '../merge/base.js';
import { mergeTrees } from '../merge/trees.js';
import { cleanMessage } from '../util/text.js';
import { commit } from './commit.js';
import type { Repository } from './repository.js';
import { switchFiles } from './switch.js';

export interface MergeOptions {
  /** Refuse anything but a fast-forward. */
  readonly fastForwardOnly?: boolean;
  /** Make a merge commit even when a fast-forward is possible. */
  readonly noFastForward?: boolean;
  readonly message?: string;
}

export type MergeResult =
  | { readonly kind: 'up-to-date' }
  | { readonly kind: 'fast-forward'; readonly commit: string }
  | { readonly kind: 'merge'; readonly commit: string }
  | { readonly kind: 'conflict'; readonly conflicts: readonly string[] };

/**
 * Brings a branch's history into HEAD: nothing to do when HEAD has it, a fast-forward when HEAD is behind,
 * otherwise a three-way merge over the merge base, committed at once when it is clean.
 */
export function merge(repo: Repository, branch: string, options: MergeOptions = {}): MergeResult {
  assertNoOperation(repo);
  const theirs = repo.resolveCommit(branch);
  const ours = repo.head();
  if (ours !== undefined && isAncestor(repo.store, theirs, ours)) {
    return { kind: 'up-to-date' };
  }
  if (ours === undefined || (isAncestor(repo.store, ours, theirs) && options.noFastForward !== true)) {
    switchFiles(repo, repo.headFiles(), repo.filesOf(theirs));
    if (ours !== undefined) {
      repo.refs.set('ORIG_HEAD', ours, `merge ${branch}: Fast-forward`);
    }
    repo.refs.updateHead(theirs, `merge ${branch}: Fast-forward`);
    return { kind: 'fast-forward', commit: theirs };
  }
  if (options.fastForwardOnly === true) {
    throw new GitError('not_fast_forward', `cannot merge ${branch}: the histories have diverged and a fast-forward was asked for`);
  }
  const style = conflictStyle(repo);
  const head = repo.headFiles();
  const result = mergeTrees(repo.store, mergeBaseFiles(repo.store, ours, theirs, style), head, repo.filesOf(theirs), { ours: 'HEAD', base: 'base', theirs: branch }, style);
  applyTreeMerge(repo, head, result);
  repo.refs.set('ORIG_HEAD', ours, `merge ${branch}`);
  repo.refs.set('MERGE_HEAD', theirs, `merge ${branch}`);
  repo.mergeMessage = cleanMessage(options.message ?? `Merge branch '${branch}'`);
  if (result.conflicts.length > 0) {
    return { kind: 'conflict', conflicts: result.conflicts.map((conflict) => conflict.path) };
  }
  return { kind: 'merge', commit: commit(repo) };
}

/** Commits the merge in progress once nothing is unmerged. */
export function mergeContinue(repo: Repository): string {
  if (repo.refs.get('MERGE_HEAD') === undefined) {
    throw new GitError('no_merge', 'there is no merge to continue');
  }
  return commit(repo);
}

export function mergeAbort(repo: Repository): void {
  abortOperation(repo, 'merge');
}
