import { GitError } from '../errors.js';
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

/** Records the index as a new commit on the current branch (or detached HEAD) and returns its id. */
export function commit(repo: Repository, message: string, options: CommitOptions = {}): string {
  const text = cleanMessage(message);
  if (text === '') {
    throw new GitError('invalid_args', 'the commit message is empty');
  }
  const head = repo.head();
  const previous = head === undefined ? undefined : repo.store.commit(head);
  if (options.amend === true && previous === undefined) {
    throw new GitError('no_commits', 'there is no commit to amend');
  }
  const tree = repo.index.writeTree(repo.store);
  if (options.allowEmpty !== true && options.amend !== true && (previous === undefined ? repo.index.size() === 0 : previous.tree === tree)) {
    throw new GitError('nothing_to_commit', 'nothing to commit');
  }
  const signature = repo.signature();
  const parents = options.amend === true ? (previous?.parents ?? []) : head === undefined ? [] : [head];
  const author = options.author ?? (options.amend === true && previous !== undefined ? previous.author : signature);
  const id = repo.store.put({ type: 'commit', tree, parents, author, committer: signature, message: text });
  const kind = options.amend === true ? 'commit (amend)' : head === undefined ? 'commit (initial)' : 'commit';
  repo.refs.updateHead(id, `${kind}: ${subjectOf(text)}`);
  return id;
}
