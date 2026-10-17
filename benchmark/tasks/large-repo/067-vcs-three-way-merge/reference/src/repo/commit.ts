import { GitError } from '../errors.js';
import { endOperation } from '../merge/apply.js';
import type { Signature } from '../objects/types.js';
import { cleanMessage, subjectOf } from '../util/text.js';
import type { Repository } from './repository.js';

export interface CommitOptions {
  /** Commit even when the tree is the same as HEAD's. */
  readonly allowEmpty?: boolean;
  /** Replace HEAD's commit instead of adding one on top (its parents and author are kept). */
  readonly amend?: boolean;
  readonly author?: Signature;
}

/**
 * Records the index as a new commit on the current branch (or detached HEAD) and returns its id. During a
 * merge the commit has the merged commit as second parent and, without a message, the merge's message;
 * during a cherry-pick it takes the picked commit's author and, without a message, its message.
 */
export function commit(repo: Repository, message?: string, options: CommitOptions = {}): string {
  const conflicts = repo.index.conflicts();
  if (conflicts.length > 0) {
    throw new GitError('unmerged_paths', `fix the conflicts first: ${conflicts.join(', ')}`);
  }
  const mergeHead = repo.refs.get('MERGE_HEAD');
  const pickHead = repo.refs.get('CHERRY_PICK_HEAD');
  const picked = pickHead === undefined ? undefined : repo.store.commit(pickHead);
  const text = cleanMessage(message ?? (mergeHead !== undefined ? (repo.mergeMessage ?? '') : (picked?.message ?? '')));
  if (text === '') {
    throw new GitError('invalid_args', 'the commit message is empty');
  }
  const head = repo.head();
  const previous = head === undefined ? undefined : repo.store.commit(head);
  if (options.amend === true && previous === undefined) {
    throw new GitError('no_commits', 'there is no commit to amend');
  }
  const merging = mergeHead !== undefined && head !== undefined && options.amend !== true;
  const tree = repo.index.writeTree(repo.store);
  if (!merging && options.allowEmpty !== true && options.amend !== true && (previous === undefined ? repo.index.size() === 0 : previous.tree === tree)) {
    throw new GitError('nothing_to_commit', 'nothing to commit');
  }
  const signature = repo.signature();
  const parents = options.amend === true ? (previous?.parents ?? []) : head === undefined ? [] : merging ? [head, mergeHead as string] : [head];
  const author = options.author ?? picked?.author ?? (options.amend === true && previous !== undefined ? previous.author : signature);
  const id = repo.store.put({ type: 'commit', tree, parents, author, committer: signature, message: text });
  const kind = options.amend === true ? 'commit (amend)' : head === undefined ? 'commit (initial)' : merging ? 'commit (merge)' : 'commit';
  repo.refs.updateHead(id, `${kind}: ${subjectOf(text)}`);
  endOperation(repo);
  return id;
}
