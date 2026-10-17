import { GitError } from '../errors.js';
import { isAncestor } from '../history/graph.js';
import type { Repository } from './repository.js';
import { switchFiles } from './switch.js';

export interface MergeOptions {
  /** Refuse anything but a fast-forward. */
  readonly fastForwardOnly?: boolean;
  readonly message?: string;
}

export type MergeResult = { readonly kind: 'up-to-date' } | { readonly kind: 'fast-forward'; readonly commit: string };

/** Brings a branch's history into HEAD: nothing to do when HEAD already has it, a fast-forward when HEAD is behind. */
export function merge(repo: Repository, branch: string, options: MergeOptions = {}): MergeResult {
  const theirs = repo.resolveCommit(branch);
  const ours = repo.head();
  if (ours !== undefined && isAncestor(repo.store, theirs, ours)) {
    return { kind: 'up-to-date' };
  }
  if (ours === undefined || isAncestor(repo.store, ours, theirs)) {
    switchFiles(repo, repo.headFiles(), repo.filesOf(theirs));
    if (ours !== undefined) {
      repo.refs.set('ORIG_HEAD', ours, `merge ${branch}: Fast-forward`);
    }
    repo.refs.updateHead(theirs, `merge ${branch}: Fast-forward`);
    return { kind: 'fast-forward', commit: theirs };
  }
  const why = options.fastForwardOnly === true ? 'a fast-forward was asked for' : 'only fast-forwards are possible';
  throw new GitError('not_fast_forward', `cannot merge ${branch}: the histories have diverged and ${why}`);
}
