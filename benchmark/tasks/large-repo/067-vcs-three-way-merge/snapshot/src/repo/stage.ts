import { GitError } from '../errors.js';
import { isUnder, normalizePath } from '../paths.js';
import { ignoreRules, worktreeVersion } from './files.js';
import type { Repository } from './repository.js';

/** Stages paths (files or directories, `.` for everything): new and changed files are added, missing ones removed. */
export function add(repo: Repository, paths: readonly string[]): void {
  const rules = ignoreRules(repo);
  const targets = new Set<string>();
  for (const raw of paths) {
    const dir = raw === '.' || raw === '' ? '' : normalizePath(raw);
    const inTree = repo.worktree.under(dir);
    const inIndex = repo.index.paths().filter((path) => isUnder(path, dir));
    if (inTree.length === 0 && inIndex.length === 0) {
      throw new GitError('invalid_path', `pathspec '${raw}' did not match any files`);
    }
    for (const path of inTree) {
      if (repo.index.has(path) || !rules.ignores(path)) {
        targets.add(path);
      } else if (path === dir) {
        throw new GitError('invalid_path', `${path} is ignored`);
      }
    }
    for (const path of inIndex) {
      targets.add(path);
    }
  }
  for (const path of targets) {
    const version = worktreeVersion(repo, path);
    if (version === undefined) {
      repo.index.remove(path);
    } else {
      repo.store.putBlob(repo.worktree.read(path) as string);
      repo.index.set(path, version);
    }
  }
}

/** Unstages and deletes files (with `cached`, only unstages them). */
export function rm(repo: Repository, paths: readonly string[], cached = false): void {
  const targets: string[] = [];
  for (const raw of paths) {
    const dir = normalizePath(raw);
    const matched = repo.index.paths().filter((path) => isUnder(path, dir));
    if (matched.length === 0) {
      throw new GitError('invalid_path', `pathspec '${raw}' did not match any tracked files`);
    }
    targets.push(...matched);
  }
  for (const path of targets) {
    repo.index.remove(path);
    if (!cached) {
      repo.worktree.remove(path);
    }
  }
}
