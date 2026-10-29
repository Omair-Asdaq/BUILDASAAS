import { GitError } from '../errors.js';
import { isAncestor } from '../history/graph.js';
import { checkRefName } from '../refs/refs.js';
import type { Repository } from './repository.js';

export interface BranchInfo {
  readonly name: string;
  readonly id: string;
  readonly current: boolean;
}

export function createBranch(repo: Repository, name: string, start = 'HEAD', force = false): string {
  checkRefName(name);
  const id = repo.resolveCommit(start);
  if (repo.refs.get(`refs/heads/${name}`) !== undefined && !force) {
    throw new GitError('branch_exists', `a branch named '${name}' already exists`);
  }
  if (force && repo.currentBranch() === name) {
    throw new GitError('current_branch', `cannot force-update the current branch ${name}`);
  }
  repo.refs.set(`refs/heads/${name}`, id, `branch: Created from ${start}`);
  return id;
}

/** Deletes a branch; one not merged into HEAD needs `force`. */
export function deleteBranch(repo: Repository, name: string, force = false): void {
  const id = repo.refs.get(`refs/heads/${name}`);
  if (id === undefined) {
    throw new GitError('unknown_branch', `no branch named '${name}'`);
  }
  if (repo.currentBranch() === name) {
    throw new GitError('current_branch', `cannot delete the current branch ${name}`);
  }
  const head = repo.head();
  if (!force && (head === undefined || !isAncestor(repo.store, id, head))) {
    throw new GitError('not_merged', `the branch '${name}' is not fully merged`);
  }
  repo.refs.delete(`refs/heads/${name}`, 'branch: deleted');
}

export function renameBranch(repo: Repository, from: string, to: string): void {
  checkRefName(to);
  const id = repo.refs.get(`refs/heads/${from}`);
  if (id === undefined) {
    throw new GitError('unknown_branch', `no branch named '${from}'`);
  }
  if (repo.refs.get(`refs/heads/${to}`) !== undefined) {
    throw new GitError('branch_exists', `a branch named '${to}' already exists`);
  }
  repo.refs.set(`refs/heads/${to}`, id, `branch: renamed refs/heads/${from} to refs/heads/${to}`);
  repo.refs.delete(`refs/heads/${from}`, `branch: renamed to ${to}`);
  if (repo.currentBranch() === from) {
    repo.refs.attachHead(to, `branch: renamed ${from} to ${to}`);
  }
}

export function listBranches(repo: Repository): BranchInfo[] {
  const current = repo.currentBranch();
  return repo.refs.list('refs/heads/').map(([ref, id]) => {
    const name = ref.slice('refs/heads/'.length);
    return { name, id, current: name === current };
  });
}

export function createTag(repo: Repository, name: string, rev = 'HEAD'): string {
  checkRefName(name);
  if (repo.refs.get(`refs/tags/${name}`) !== undefined) {
    throw new GitError('branch_exists', `tag '${name}' already exists`);
  }
  const id = repo.resolveCommit(rev);
  repo.refs.set(`refs/tags/${name}`, id, 'tag');
  return id;
}

export function deleteTag(repo: Repository, name: string): void {
  if (!repo.refs.delete(`refs/tags/${name}`)) {
    throw new GitError('invalid_ref', `no tag named '${name}'`);
  }
}

/** The names to show next to each commit: `HEAD -> main`, `tag: v1`, branches. */
export function decorations(repo: Repository): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (id: string, name: string) => out.set(id, [...(out.get(id) ?? []), name]);
  const head = repo.head();
  const current = repo.currentBranch();
  if (head !== undefined && current === null) {
    add(head, 'HEAD');
  }
  for (const { name, id } of listBranches(repo)) {
    add(id, name === current ? `HEAD -> ${name}` : name);
  }
  for (const [ref, id] of repo.refs.list('refs/tags/')) {
    add(id, `tag: ${ref.slice('refs/tags/'.length)}`);
  }
  for (const [id, names] of out) {
    out.set(id, names.sort((a, b) => (a.startsWith('HEAD') ? -1 : b.startsWith('HEAD') ? 1 : 0)));
  }
  return out;
}
