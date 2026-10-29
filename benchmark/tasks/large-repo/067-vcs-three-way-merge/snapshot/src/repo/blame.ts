import { GitError } from '../errors.js';
import { lineMapping } from '../diff/myers.js';
import { lookup } from '../objects/tree.js';
import type { FileVersion } from '../objects/types.js';
import { normalizePath } from '../paths.js';
import { splitLines } from '../util/text.js';
import type { Repository } from './repository.js';

export interface BlameLine {
  /** 1-based. */
  readonly line: number;
  readonly commit: string;
  readonly author: string;
  readonly time: number;
  readonly content: string;
}

/** For every line of a file at a revision, the commit that last changed it, following first parents. */
export function blame(repo: Repository, path: string, rev = 'HEAD'): BlameLine[] {
  const file = normalizePath(path);
  let commitId = repo.resolveCommit(rev);
  let version = lookup(repo.store, repo.store.commit(commitId).tree, file);
  if (version === undefined) {
    throw new GitError('invalid_path', `no file ${file} in ${rev}`);
  }
  const finalLines = splitLines(repo.store.blob(version.id).content);
  const owners = new Array<string>(finalLines.length).fill('');
  let lines = finalLines;
  /** Pairs of (line in the version being looked at, line in the final file). */
  let pending: [number, number][] = finalLines.map((_, index) => [index, index]);
  while (pending.length > 0) {
    const commit = repo.store.commit(commitId);
    const parent = commit.parents[0];
    const parentVersion: FileVersion | undefined = parent === undefined ? undefined : lookup(repo.store, repo.store.commit(parent).tree, file);
    if (parent === undefined || parentVersion === undefined) {
      for (const [, final] of pending) {
        owners[final] = commitId;
      }
      break;
    }
    if (parentVersion.id === version.id) {
      commitId = parent;
      continue;
    }
    const parentLines = splitLines(repo.store.blob(parentVersion.id).content);
    const mapping = lineMapping(lines, parentLines);
    const next: [number, number][] = [];
    for (const [current, final] of pending) {
      const before = mapping[current] as number;
      if (before < 0) {
        owners[final] = commitId;
      } else {
        next.push([before, final]);
      }
    }
    pending = next;
    lines = parentLines;
    version = parentVersion;
    commitId = parent;
  }
  return finalLines.map((content, index) => {
    const owner = repo.store.commit(owners[index] as string);
    return { line: index + 1, commit: owners[index] as string, author: owner.author.name, time: owner.author.time, content };
  });
}
