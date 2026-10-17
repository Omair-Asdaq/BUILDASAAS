import { GitError } from '../errors.js';
import { ancestors, walk } from '../history/graph.js';
import { TREE_MODE } from '../objects/types.js';
import { isUnder, normalizePath } from '../paths.js';
import { abbreviate } from '../util/hash.js';
import { splitLines } from '../util/text.js';
import { ignoreRules } from './files.js';
import type { Repository } from './repository.js';

/** Removes untracked files (ignored ones too with `ignored`); with `dryRun` only lists them. Returns the paths, sorted. */
export function clean(repo: Repository, options: { dryRun?: boolean; ignored?: boolean; paths?: readonly string[] } = {}): string[] {
  const rules = ignoreRules(repo);
  const scopes = (options.paths ?? []).map((path) => normalizePath(path));
  const doomed = repo.worktree
    .paths()
    .filter((path) => !repo.index.has(path))
    .filter((path) => options.ignored === true || !rules.ignores(path))
    .filter((path) => scopes.length === 0 || scopes.some((scope) => isUnder(path, scope)));
  if (options.dryRun !== true) {
    for (const path of doomed) {
      repo.worktree.remove(path);
    }
  }
  return doomed;
}

export interface GrepMatch {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

/** Lines matching a pattern in the tracked files (the working tree's copies), or in a revision's files. */
export function grep(repo: Repository, pattern: string, options: { rev?: string; ignoreCase?: boolean } = {}): GrepMatch[] {
  let regex: RegExp;
  try {
    regex = new RegExp(pattern, options.ignoreCase === true ? 'i' : '');
  } catch {
    throw new GitError('invalid_args', `'${pattern}' is not a pattern`);
  }
  const files: [string, string][] =
    options.rev === undefined
      ? repo.index.paths().map((path): [string, string] => [path, repo.worktree.read(path) ?? ''])
      : [...repo.filesOf(repo.resolveCommit(options.rev))].map(([path, version]): [string, string] => [path, repo.store.blob(version.id).content]);
  const out: GrepMatch[] = [];
  for (const [path, content] of files) {
    splitLines(content).forEach((line, index) => {
      const text = line.replace(/\n$/, '');
      if (regex.test(text)) {
        out.push({ path, line: index + 1, text });
      }
    });
  }
  return out;
}

/** The nearest tag behind a commit: `tag` when it is tagged, else `tag-<commits since>-g<abbreviated id>`. */
export function describe(repo: Repository, rev = 'HEAD'): string {
  const id = repo.resolveCommit(rev);
  const tags = new Map<string, string[]>();
  for (const [ref, target] of repo.refs.list('refs/tags/')) {
    tags.set(target, [...(tags.get(target) ?? []), ref.slice('refs/tags/'.length)]);
  }
  const history = walk(repo.store, [id]);
  for (const candidate of history) {
    const names = tags.get(candidate);
    if (names === undefined) {
      continue;
    }
    const name = [...names].sort()[0] as string;
    if (candidate === id) {
      return name;
    }
    const since = [...ancestors(repo.store, id)].filter((commit) => !ancestors(repo.store, candidate).has(commit)).length;
    return `${name}-${since}-g${abbreviate(id)}`;
  }
  throw new GitError('unknown_revision', `no tag can describe ${abbreviate(id)}`);
}

/** Commits per author, most first, then by name; each with the subjects of their commits. */
export function shortlog(repo: Repository, rev = 'HEAD'): { author: string; subjects: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const entry of repo.log({ rev })) {
    groups.set(entry.author.name, [...(groups.get(entry.author.name) ?? []), entry.subject]);
  }
  return [...groups]
    .map(([author, subjects]) => ({ author, subjects: subjects.reverse() }))
    .sort((a, b) => b.subjects.length - a.subjects.length || (a.author < b.author ? -1 : 1));
}

/** How many commits `a` has that `b` does not, and the other way round. */
export function aheadBehind(repo: Repository, a: string, b: string): { ahead: number; behind: number } {
  const left = ancestors(repo.store, repo.resolveCommit(a));
  const right = ancestors(repo.store, repo.resolveCommit(b));
  return { ahead: [...left].filter((id) => !right.has(id)).length, behind: [...right].filter((id) => !left.has(id)).length };
}

/** The branches whose history contains a commit, sorted. */
export function branchesContaining(repo: Repository, rev: string): string[] {
  const id = repo.resolveCommit(rev);
  return repo
    .branches()
    .filter((branch) => ancestors(repo.store, branch.id).has(id))
    .map((branch) => branch.name);
}

/** A revision's files with a prefix, as `{ path, content, executable }`, by path. */
export function archive(repo: Repository, rev = 'HEAD', prefix = ''): { path: string; content: string; executable: boolean }[] {
  return [...repo.filesOf(repo.resolveCommit(rev))].map(([path, version]) => ({ path: `${prefix}${path}`, content: repo.store.blob(version.id).content, executable: version.mode === '100755' }));
}

/** Objects nothing reaches: not from any ref, reflog, stash, the index or the special refs. */
export function unreachable(repo: Repository): string[] {
  const reached = new Set<string>();
  const markTree = (treeId: string) => {
    if (reached.has(treeId)) {
      return;
    }
    reached.add(treeId);
    for (const entry of repo.store.tree(treeId).entries) {
      if (entry.mode === TREE_MODE) {
        markTree(entry.id);
      } else {
        reached.add(entry.id);
      }
    }
  };
  const starts = new Set<string>();
  const head = repo.head();
  if (head !== undefined) {
    starts.add(head);
  }
  for (const prefix of ['refs/', 'ORIG_HEAD', 'MERGE_HEAD', 'CHERRY_PICK_HEAD']) {
    for (const [, id] of repo.refs.list(prefix)) {
      starts.add(id);
    }
  }
  for (const name of ['HEAD', ...repo.refs.list('refs/').map(([ref]) => ref)]) {
    for (const entry of repo.refs.reflog(name)) {
      for (const id of [entry.old, entry.new]) {
        if (id !== null && repo.store.has(id)) {
          starts.add(id);
        }
      }
    }
  }
  for (const start of starts) {
    for (const id of ancestors(repo.store, start)) {
      if (!reached.has(id)) {
        reached.add(id);
        markTree(repo.store.commit(id).tree);
      }
    }
  }
  for (const entry of repo.stashes) {
    reached.add(entry.base);
    markTree(entry.indexTree);
    markTree(entry.worktreeTree);
  }
  for (const version of repo.index.files().values()) {
    reached.add(version.id);
  }
  return repo.store.ids().filter((id) => !reached.has(id));
}

/** Drops the objects nothing reaches; returns how many. */
export function prune(repo: Repository): number {
  const doomed = unreachable(repo);
  for (const id of doomed) {
    repo.store.delete(id);
  }
  return doomed.length;
}
