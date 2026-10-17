import { rulesFrom } from '../ignore/ignore.js';
import type { IgnoreRules } from '../ignore/ignore.js';
import { blobId } from '../objects/store.js';
import { sameVersion } from '../objects/types.js';
import type { FileVersion, Mode } from '../objects/types.js';
import type { Repository } from './repository.js';

/** The version of a path the working tree holds, as the index would record it. */
export function worktreeVersion(repo: Repository, path: string): FileVersion | undefined {
  const content = repo.worktree.read(path);
  return content === undefined ? undefined : { id: blobId(content), mode: repo.worktree.mode(path) as Mode };
}

export function ignoreRules(repo: Repository): IgnoreRules {
  return rulesFrom(repo.worktree.paths(), (path) => repo.worktree.read(path));
}

/** Whether a path has uncommitted changes: staged (index against HEAD) or not (working tree against index). */
export function hasLocalChange(repo: Repository, path: string, head: ReadonlyMap<string, FileVersion> = repo.headFiles()): boolean {
  const staged = repo.index.get(path);
  if (!sameVersion(head.get(path), staged)) {
    return true;
  }
  return staged !== undefined && !sameVersion(staged, worktreeVersion(repo, path));
}

/** Writes a stored version of a file into the working tree. */
export function writeVersion(repo: Repository, path: string, version: FileVersion): void {
  repo.worktree.write(path, repo.store.blob(version.id).content, version.mode === '100755');
}
