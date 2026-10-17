import { diffFiles } from '../diff/tree-diff.js';
import type { ChangeStatus } from '../diff/tree-diff.js';
import type { FileVersion } from '../objects/types.js';
import { ignoreRules, worktreeVersion } from './files.js';
import type { Repository } from './repository.js';

export interface StatusChange {
  readonly path: string;
  readonly kind: ChangeStatus;
}

export interface Status {
  /** The current branch, or null when HEAD is detached. */
  readonly branch: string | null;
  readonly head: string | undefined;
  /** The index against HEAD. */
  readonly staged: readonly StatusChange[];
  /** The working tree against the index, for tracked files. */
  readonly unstaged: readonly StatusChange[];
  /** Files in the working tree the index does not track and no ignore rule covers. */
  readonly untracked: readonly string[];
}

export function status(repo: Repository): Status {
  const staged = diffFiles(repo.headFiles(), repo.index.files()).map((change) => ({ path: change.path, kind: change.status }));
  const tracked = new Map<string, FileVersion>();
  for (const path of repo.index.paths()) {
    const version = worktreeVersion(repo, path);
    if (version !== undefined) {
      tracked.set(path, version);
    }
  }
  const unstaged = diffFiles(repo.index.files(), tracked).map((change) => ({ path: change.path, kind: change.status }));
  const rules = ignoreRules(repo);
  const untracked = repo.worktree.paths().filter((path) => !repo.index.has(path) && !rules.ignores(path));
  return { branch: repo.currentBranch(), head: repo.head(), staged, unstaged, untracked };
}

const LABELS: Readonly<Record<ChangeStatus, string>> = { added: 'new file', deleted: 'deleted', modified: 'modified', 'mode changed': 'mode change' };

function line(change: StatusChange): string {
  return `\t${`${LABELS[change.kind]}:`.padEnd(12)}${change.path}`;
}

/** The long format: the branch, then staged, unstaged and untracked sections. */
export function formatStatus(state: Status): string {
  const out = [state.branch === null ? `HEAD detached at ${state.head?.slice(0, 7) ?? '(nothing)'}` : `On branch ${state.branch}`];
  if (state.head === undefined) {
    out.push('', 'No commits yet');
  }
  const sections: [string, string[]][] = [
    ['Changes to be committed:', state.staged.map(line)],
    ['Changes not staged for commit:', state.unstaged.map(line)],
    ['Untracked files:', state.untracked.map((path) => `\t${path}`)],
  ];
  for (const [title, lines] of sections) {
    if (lines.length > 0) {
      out.push('', title, ...lines);
    }
  }
  if (state.staged.length === 0 && state.unstaged.length === 0) {
    out.push('', state.untracked.length === 0 ? 'nothing to commit, working tree clean' : 'nothing added to commit but untracked files present');
  }
  return out.join('\n');
}
