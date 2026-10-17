import { GitError } from '../errors.js';
import { abortOperation, applyTreeMerge, assertNoOperation, conflictStyle } from '../merge/apply.js';
import { mergeTrees } from '../merge/trees.js';
import type { FileVersion } from '../objects/types.js';
import { abbreviate } from '../util/hash.js';
import { subjectOf } from '../util/text.js';
import { commit } from './commit.js';
import type { Repository } from './repository.js';

export type PickResult = { readonly kind: 'picked'; readonly commit: string } | { readonly kind: 'conflict'; readonly conflicts: readonly string[] };

/**
 * Applies the changes a commit made as a three-way merge of HEAD and the commit over the commit's parent,
 * and commits them with the picked commit's message and author; conflicts wait for `commit`.
 */
export function cherryPick(repo: Repository, rev: string): PickResult {
  assertNoOperation(repo);
  const id = repo.resolveCommit(rev);
  const picked = repo.store.commit(id);
  if (picked.parents.length > 1) {
    throw new GitError('invalid_args', `${rev} is a merge commit; it cannot be picked`);
  }
  if (repo.head() === undefined) {
    throw new GitError('no_commits', 'there is no commit to pick onto');
  }
  const base = picked.parents[0] === undefined ? new Map<string, FileVersion>() : repo.filesOf(picked.parents[0]);
  const head = repo.headFiles();
  const label = `${abbreviate(id)} (${subjectOf(picked.message)})`;
  const result = mergeTrees(repo.store, base, head, repo.filesOf(id), { ours: 'HEAD', base: `parent of ${label}`, theirs: label }, conflictStyle(repo));
  applyTreeMerge(repo, head, result);
  if (result.conflicts.length > 0) {
    repo.refs.set('CHERRY_PICK_HEAD', id, `cherry-pick ${rev}`);
    return { kind: 'conflict', conflicts: result.conflicts.map((conflict) => conflict.path) };
  }
  return { kind: 'picked', commit: commit(repo, picked.message, { author: picked.author }) };
}

export function cherryPickAbort(repo: Repository): void {
  abortOperation(repo, 'cherry-pick');
}
