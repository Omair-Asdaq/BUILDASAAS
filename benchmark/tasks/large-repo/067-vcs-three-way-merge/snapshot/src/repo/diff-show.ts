import { diffStat, formatStat } from '../diff/stat.js';
import { diffFiles } from '../diff/tree-diff.js';
import type { Change } from '../diff/tree-diff.js';
import { unifiedDiff } from '../diff/unified.js';
import { formatMedium, log } from '../history/log.js';
import type { FileVersion } from '../objects/types.js';
import { isUnder, normalizePath } from '../paths.js';
import { isBinary } from '../util/text.js';
import { worktreeVersion } from './files.js';
import type { Repository } from './repository.js';

export interface DiffOptions {
  /** HEAD against the index, instead of the index against the working tree. */
  readonly staged?: boolean;
  /** Two revisions to compare (the second defaults to the working tree's tracked files). */
  readonly from?: string;
  readonly to?: string;
  readonly paths?: readonly string[];
  readonly context?: number;
  /** A diffstat instead of patches. */
  readonly stat?: boolean;
}

type Side = { readonly files: ReadonlyMap<string, FileVersion>; readonly text: (path: string, version: FileVersion) => string };

function stored(repo: Repository, files: ReadonlyMap<string, FileVersion>): Side {
  return { files, text: (_, version) => repo.store.blob(version.id).content };
}

function working(repo: Repository): Side {
  const files = new Map<string, FileVersion>();
  for (const path of repo.index.paths()) {
    const version = worktreeVersion(repo, path);
    if (version !== undefined) {
      files.set(path, version);
    }
  }
  return { files, text: (path) => repo.worktree.read(path) ?? '' };
}

function patchOf(change: Change, before: Side, after: Side, context: number): string {
  const lines = [`diff --git a/${change.path} b/${change.path}`];
  if (change.status === 'added') {
    lines.push(`new file mode ${change.new?.mode}`);
  } else if (change.status === 'deleted') {
    lines.push(`deleted file mode ${change.old?.mode}`);
  } else if (change.old?.mode !== change.new?.mode) {
    lines.push(`old mode ${change.old?.mode}`, `new mode ${change.new?.mode}`);
  }
  const oldText = change.old === undefined ? null : before.text(change.path, change.old);
  const newText = change.new === undefined ? null : after.text(change.path, change.new);
  if ((oldText !== null && isBinary(oldText)) || (newText !== null && isBinary(newText))) {
    return `${lines.join('\n')}\nBinary files differ\n`;
  }
  const body = change.status === 'mode changed' ? '' : unifiedDiff(change.path, oldText, newText, context);
  return `${lines.join('\n')}\n${body}`;
}

export function diff(repo: Repository, options: DiffOptions = {}): string {
  let before: Side;
  let after: Side;
  if (options.from !== undefined) {
    before = stored(repo, repo.filesOf(repo.resolveCommit(options.from)));
    after = options.to === undefined ? working(repo) : stored(repo, repo.filesOf(repo.resolveCommit(options.to)));
  } else if (options.staged === true) {
    before = stored(repo, repo.headFiles());
    after = stored(repo, repo.index.files());
  } else {
    before = stored(repo, repo.index.files());
    after = working(repo);
  }
  const filters = (options.paths ?? []).map((path) => normalizePath(path));
  const changes = diffFiles(before.files, after.files).filter((change) => filters.length === 0 || filters.some((filter) => isUnder(change.path, filter)));
  if (options.stat === true) {
    const text = (change: Change, side: 'old' | 'new') => {
      const version = side === 'old' ? change.old : change.new;
      return version === undefined ? '' : (side === 'old' ? before : after).text(change.path, version);
    };
    return formatStat(diffStat(changes, text));
  }
  return changes.map((change) => patchOf(change, before, after, options.context ?? 3)).join('');
}

/** A commit's header and message, then its changes against its first parent. */
export function show(repo: Repository, rev = 'HEAD'): string {
  const id = repo.resolveCommit(rev);
  const [entry] = log(repo.store, { starts: [id], max: 1 });
  const parent = repo.store.commit(id).parents[0];
  const before = stored(repo, parent === undefined ? new Map() : repo.filesOf(parent));
  const after = stored(repo, repo.filesOf(id));
  const patches = diffFiles(before.files, after.files).map((change) => patchOf(change, before, after, 3));
  return `${formatMedium(entry === undefined ? [] : [entry])}\n${patches.join('')}`;
}
