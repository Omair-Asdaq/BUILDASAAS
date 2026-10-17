import { GitError } from '../errors.js';
import { diffFiles } from '../diff/tree-diff.js';
import { readTree, writeTree } from '../objects/tree.js';
import { sameVersion } from '../objects/types.js';
import type { FileVersion } from '../objects/types.js';
import { abbreviate } from '../util/hash.js';
import { subjectOf } from '../util/text.js';
import { hasLocalChange, worktreeVersion, writeVersion } from './files.js';
import type { Repository } from './repository.js';

export interface StashEntry {
  readonly message: string;
  /** The commit the changes were made on. */
  readonly base: string;
  readonly indexTree: string;
  /** The tracked files as they were in the working tree. */
  readonly worktreeTree: string;
}

/** Saves staged and unstaged changes to tracked files, then puts HEAD's files back. */
export function stashPush(repo: Repository, message?: string): StashEntry {
  const base = repo.head();
  if (base === undefined) {
    throw new GitError('no_commits', 'there is nothing to stash on yet');
  }
  const head = repo.headFiles();
  const tracked = new Set([...head.keys(), ...repo.index.paths()]);
  const working = new Map<string, FileVersion>();
  for (const path of tracked) {
    const version = worktreeVersion(repo, path);
    if (version !== undefined) {
      repo.store.putBlob(repo.worktree.read(path) as string);
      working.set(path, version);
    }
  }
  const headTree = repo.store.commit(base).tree;
  const indexTree = repo.index.writeTree(repo.store);
  const worktreeTree = working.size === 0 ? repo.store.put({ type: 'tree', entries: [] }) : writeTree(repo.store, working);
  if (indexTree === headTree && worktreeTree === headTree) {
    throw new GitError('nothing_to_commit', 'no local changes to save');
  }
  const branch = repo.currentBranch() ?? '(no branch)';
  const entry: StashEntry = {
    message: message === undefined ? `WIP on ${branch}: ${abbreviate(base)} ${subjectOf(repo.store.commit(base).message)}` : `On ${branch}: ${message}`,
    base,
    indexTree,
    worktreeTree,
  };
  repo.stashes.unshift(entry);
  for (const path of tracked) {
    const version = head.get(path);
    if (version === undefined) {
      repo.index.remove(path);
      repo.worktree.remove(path);
    } else {
      repo.index.set(path, version);
      writeVersion(repo, path, version);
    }
  }
  return entry;
}

function entryAt(repo: Repository, n: number): StashEntry {
  const entry = repo.stashes[n];
  if (entry === undefined) {
    throw new GitError('empty_stash', n === 0 ? 'no stash entries' : `stash@{${n}} does not exist`);
  }
  return entry;
}

/**
 * Applies a stash's changes to the working tree (and stages what was staged). Each changed path must be as
 * the stash's base had it, in HEAD and with no local changes.
 */
export function stashApply(repo: Repository, n = 0): void {
  const entry = entryAt(repo, n);
  const base = repo.filesOf(entry.base);
  const staged = readTree(repo.store, entry.indexTree);
  const changes = diffFiles(base, readTree(repo.store, entry.worktreeTree));
  const stagedChanges = diffFiles(base, staged);
  const head = repo.headFiles();
  const paths = new Set([...changes, ...stagedChanges].map((change) => change.path));
  const blocked = [...paths].filter((path) => hasLocalChange(repo, path, head) || !sameVersion(head.get(path), base.get(path)));
  if (blocked.length > 0) {
    throw new GitError('would_overwrite', `local changes to ${blocked.join(', ')} would be overwritten by the stash`);
  }
  for (const change of stagedChanges) {
    if (change.new === undefined) {
      repo.index.remove(change.path);
    } else {
      repo.index.set(change.path, change.new);
    }
  }
  for (const change of changes) {
    if (change.new === undefined) {
      repo.worktree.remove(change.path);
    } else {
      writeVersion(repo, change.path, change.new);
    }
  }
}

export function stashDrop(repo: Repository, n = 0): void {
  entryAt(repo, n);
  repo.stashes.splice(n, 1);
}

export function stashList(repo: Repository): string[] {
  return repo.stashes.map((entry, index) => `stash@{${index}}: ${entry.message}`);
}
