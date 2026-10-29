import { GitError } from '../errors.js';
import { diffFiles } from '../diff/tree-diff.js';
import { diffHunks } from '../diff/unified.js';
import type { FileVersion } from '../objects/types.js';
import { applyHunks } from '../patch/patch.js';
import { commit } from './commit.js';
import { hasLocalChange } from './files.js';
import type { Repository } from './repository.js';
import { switchFiles } from './switch.js';

export type PickResult = { readonly kind: 'picked'; readonly commit: string };

/**
 * Applies the changes a commit made (against its parent) on top of HEAD and commits them with the picked
 * commit's message and author. A file's patch must apply with its exact context, or the pick fails.
 */
export function cherryPick(repo: Repository, rev: string): PickResult {
  const id = repo.resolveCommit(rev);
  const picked = repo.store.commit(id);
  if (picked.parents.length > 1) {
    throw new GitError('invalid_args', `${rev} is a merge commit; it cannot be picked`);
  }
  if (repo.head() === undefined) {
    throw new GitError('no_commits', 'there is no commit to pick onto');
  }
  const before = picked.parents[0] === undefined ? new Map<string, FileVersion>() : repo.filesOf(picked.parents[0]);
  const changes = diffFiles(before, repo.filesOf(id));
  const head = repo.headFiles();
  const blocked = changes.filter((change) => hasLocalChange(repo, change.path, head));
  if (blocked.length > 0) {
    throw new GitError('would_overwrite', `local changes to ${blocked.map((change) => change.path).join(', ')} would be overwritten`);
  }
  const result = new Map(head);
  for (const change of changes) {
    const current = head.get(change.path);
    if (change.status === 'added') {
      if (current !== undefined && current.id !== change.new?.id) {
        throw new GitError('patch_failed', `${change.path} already exists`);
      }
      result.set(change.path, change.new as FileVersion);
    } else if (change.status === 'deleted') {
      if (current === undefined || current.id !== change.old?.id) {
        throw new GitError('patch_failed', `${change.path} has changed since`);
      }
      result.delete(change.path);
    } else {
      const old = change.old as FileVersion;
      const next = change.new as FileVersion;
      if (current === undefined) {
        throw new GitError('patch_failed', `${change.path} does not exist`);
      }
      const mode = current.mode === old.mode ? next.mode : current.mode;
      if (old.id === next.id) {
        result.set(change.path, { id: current.id, mode });
        continue;
      }
      const text = applyHunks(repo.store.blob(current.id).content, diffHunks(repo.store.blob(old.id).content, repo.store.blob(next.id).content));
      result.set(change.path, { id: repo.store.putBlob(text), mode });
    }
  }
  switchFiles(repo, head, result);
  return { kind: 'picked', commit: commit(repo, picked.message, { author: picked.author }) };
}
