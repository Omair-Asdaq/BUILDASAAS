import { GitError } from '../errors.js';
import type { FileVersion } from '../objects/types.js';
import { isUnder, normalizePath } from '../paths.js';
import { writeVersion } from './files.js';
import type { Repository } from './repository.js';

/** `mv`: renames a tracked file or directory in the working tree and the index. */
export function move(repo: Repository, from: string, to: string, force = false): void {
  const source = normalizePath(from);
  const target = normalizePath(to);
  const tracked = repo.index.paths().filter((path) => isUnder(path, source));
  if (tracked.length === 0) {
    throw new GitError('invalid_path', `${source} is not under version control`);
  }
  if (isUnder(target, source)) {
    throw new GitError('invalid_path', `cannot move ${source} into itself`);
  }
  const renames = tracked.map((path): [string, string] => [path, `${target}${path.slice(source.length)}`]);
  const taken = renames.filter(([, next]) => repo.worktree.exists(next) || repo.index.has(next));
  if (taken.length > 0 && !force) {
    throw new GitError('would_overwrite', `destination exists: ${taken.map(([, next]) => next).join(', ')}`);
  }
  for (const [path, next] of renames) {
    const content = repo.worktree.read(path);
    const version = repo.index.get(path) as FileVersion;
    repo.index.remove(path);
    repo.index.set(next, version);
    repo.worktree.remove(path);
    if (content !== undefined) {
      repo.worktree.write(next, content, version.mode === '100755');
    }
  }
}

/**
 * `restore`: with `staged`, puts the source's versions (HEAD by default) back in the index; otherwise
 * puts the index's versions (or the source's, when given) back in the working tree.
 */
export function restore(repo: Repository, paths: readonly string[], options: { staged?: boolean; source?: string } = {}): void {
  const source = options.source === undefined ? null : repo.filesOf(repo.resolveCommit(options.source));
  const from = options.staged === true ? (source ?? repo.headFiles()) : (source ?? repo.index.files());
  for (const raw of paths) {
    const dir = normalizePath(raw);
    const known = new Set([...from.keys(), ...repo.index.paths()].filter((path) => isUnder(path, dir)));
    if (known.size === 0) {
      throw new GitError('invalid_path', `pathspec '${raw}' did not match any file known to git`);
    }
    for (const path of known) {
      const version = from.get(path);
      if (options.staged === true) {
        if (version === undefined) {
          repo.index.remove(path);
        } else {
          repo.index.set(path, version);
        }
      } else if (version === undefined) {
        repo.worktree.remove(path);
      } else {
        writeVersion(repo, path, version);
      }
    }
  }
}
