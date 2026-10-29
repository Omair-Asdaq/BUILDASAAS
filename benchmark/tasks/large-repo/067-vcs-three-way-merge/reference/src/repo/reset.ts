import { endOperation } from '../merge/apply.js';
import type { Repository } from './repository.js';
import { writeVersion } from './files.js';

export type ResetMode = 'soft' | 'mixed' | 'hard';

/**
 * Moves the current branch (or detached HEAD) to a revision, remembering the old one in ORIG_HEAD. `mixed`
 * also resets the index, `hard` the index and the tracked files in the working tree.
 */
export function reset(repo: Repository, rev = 'HEAD', mode: ResetMode = 'mixed'): void {
  const target = repo.resolveCommit(rev);
  const old = repo.head();
  const tracked = repo.index.paths();
  if (old !== undefined) {
    repo.refs.set('ORIG_HEAD', old, `reset: moving to ${rev}`);
  }
  repo.refs.updateHead(target, `reset: moving to ${rev}`);
  if (mode === 'soft') {
    return;
  }
  const files = repo.filesOf(target);
  repo.index.replace(files);
  endOperation(repo);
  if (mode === 'hard') {
    for (const path of new Set([...tracked, ...files.keys()])) {
      const version = files.get(path);
      if (version === undefined) {
        repo.worktree.remove(path);
      } else {
        writeVersion(repo, path, version);
      }
    }
  }
}
