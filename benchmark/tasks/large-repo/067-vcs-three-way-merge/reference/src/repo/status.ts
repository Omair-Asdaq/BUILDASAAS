import { diffFiles } from '../diff/tree-diff.js';
import type { ChangeStatus } from '../diff/tree-diff.js';
import type { Stages } from '../index/index.js';
import type { ConflictKind } from '../merge/trees.js';
import type { FileVersion } from '../objects/types.js';
import { ignoreRules, worktreeVersion } from './files.js';
import type { Repository } from './repository.js';

export interface StatusChange {
  readonly path: string;
  readonly kind: ChangeStatus;
}

export interface UnmergedPath {
  readonly path: string;
  readonly kind: ConflictKind;
}

export interface Status {
  /** The current branch, or null when HEAD is detached. */
  readonly branch: string | null;
  readonly head: string | undefined;
  /** The index against HEAD (conflicted paths aside). */
  readonly staged: readonly StatusChange[];
  /** The working tree against the index, for tracked files (conflicted paths aside). */
  readonly unstaged: readonly StatusChange[];
  /** Files in the working tree the index does not track and no ignore rule covers. */
  readonly untracked: readonly string[];
  /** A merge waits to be continued or aborted. */
  readonly merging: boolean;
  /** A cherry-pick waits to be committed or aborted. */
  readonly cherryPicking: boolean;
  /** The conflicted paths, sorted. */
  readonly unmerged: readonly UnmergedPath[];
}

export function conflictKind(stages: Stages): ConflictKind {
  if (stages.ours === undefined) {
    return 'deleted by us';
  }
  if (stages.theirs === undefined) {
    return 'deleted by them';
  }
  return stages.base === undefined ? 'both added' : 'both modified';
}

export function status(repo: Repository): Status {
  const conflicted = repo.index.conflicts();
  const head = new Map([...repo.headFiles()].filter(([path]) => !conflicted.includes(path)));
  const staged = diffFiles(head, repo.index.files()).map((change) => ({ path: change.path, kind: change.status }));
  const tracked = new Map<string, FileVersion>();
  for (const path of repo.index.files().keys()) {
    const version = worktreeVersion(repo, path);
    if (version !== undefined) {
      tracked.set(path, version);
    }
  }
  const unstaged = diffFiles(repo.index.files(), tracked).map((change) => ({ path: change.path, kind: change.status }));
  const rules = ignoreRules(repo);
  const untracked = repo.worktree.paths().filter((path) => !repo.index.has(path) && !rules.ignores(path));
  return {
    branch: repo.currentBranch(),
    head: repo.head(),
    staged,
    unstaged,
    untracked,
    merging: repo.refs.get('MERGE_HEAD') !== undefined,
    cherryPicking: repo.refs.get('CHERRY_PICK_HEAD') !== undefined,
    unmerged: conflicted.map((path) => ({ path, kind: conflictKind(repo.index.stages(path) as Stages) })),
  };
}

const LABELS: Readonly<Record<ChangeStatus, string>> = { added: 'new file', deleted: 'deleted', modified: 'modified', 'mode changed': 'mode change' };

function line(change: StatusChange): string {
  return `\t${`${LABELS[change.kind]}:`.padEnd(12)}${change.path}`;
}

/** The long format: the branch, the merge in progress, then staged, unmerged, unstaged and untracked sections. */
export function formatStatus(state: Status): string {
  const out = [state.branch === null ? `HEAD detached at ${state.head?.slice(0, 7) ?? '(nothing)'}` : `On branch ${state.branch}`];
  if (state.head === undefined) {
    out.push('', 'No commits yet');
  }
  if (state.merging) {
    out.push('', state.unmerged.length > 0 ? 'You have unmerged paths.' : 'All conflicts fixed but you are still merging.');
  }
  if (state.cherryPicking) {
    out.push('', state.unmerged.length > 0 ? 'You are currently cherry-picking.' : 'All conflicts fixed but you are still cherry-picking.');
  }
  const sections: [string, string[]][] = [
    ['Changes to be committed:', state.staged.map(line)],
    ['Unmerged paths:', state.unmerged.map((path) => `\t${path.kind}:   ${path.path}`)],
    ['Changes not staged for commit:', state.unstaged.map(line)],
    ['Untracked files:', state.untracked.map((path) => `\t${path}`)],
  ];
  for (const [title, lines] of sections) {
    if (lines.length > 0) {
      out.push('', title, ...lines);
    }
  }
  if (state.staged.length === 0 && state.unstaged.length === 0 && state.unmerged.length === 0) {
    out.push('', state.untracked.length === 0 ? 'nothing to commit, working tree clean' : 'nothing added to commit but untracked files present');
  }
  return out.join('\n');
}
