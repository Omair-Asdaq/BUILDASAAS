import type { ObjectStore } from '../objects/store.js';

/** Every commit reachable from `id`, itself included. */
export function ancestors(store: ObjectStore, id: string): Set<string> {
  const seen = new Set<string>();
  const stack = [id];
  while (stack.length > 0) {
    const commit = stack.pop() as string;
    if (seen.has(commit)) {
      continue;
    }
    seen.add(commit);
    stack.push(...store.commit(commit).parents);
  }
  return seen;
}

export function isAncestor(store: ObjectStore, ancestor: string, descendant: string): boolean {
  return ancestors(store, descendant).has(ancestor);
}

function commitTime(store: ObjectStore, cache: Map<string, number>, id: string): number {
  let time = cache.get(id);
  if (time === undefined) {
    time = store.commit(id).committer.time;
    cache.set(id, time);
  }
  return time;
}

/** A merge base of two commits: their newest common ancestor (ties by id), or null when they share no history. */
export function mergeBase(store: ObjectStore, a: string, b: string): string | null {
  const theirs = ancestors(store, b);
  const cache = new Map<string, number>();
  const common = [...ancestors(store, a)].filter((id) => theirs.has(id));
  common.sort((x, y) => commitTime(store, cache, y) - commitTime(store, cache, x) || (x < y ? -1 : 1));
  return common[0] ?? null;
}

/**
 * Every best common ancestor of two commits (one no other common ancestor descends from), oldest first
 * (ties by id); empty when they share no history.
 */
export function mergeBases(store: ObjectStore, a: string, b: string): string[] {
  const theirs = ancestors(store, b);
  const common = [...ancestors(store, a)].filter((id) => theirs.has(id));
  const covered = new Set<string>();
  for (const id of common) {
    for (const parent of store.commit(id).parents) {
      if (!covered.has(parent)) {
        for (const ancestor of ancestors(store, parent)) {
          covered.add(ancestor);
        }
      }
    }
  }
  const cache = new Map<string, number>();
  return common.filter((id) => !covered.has(id)).sort((x, y) => commitTime(store, cache, x) - commitTime(store, cache, y) || (x < y ? -1 : 1));
}

export interface WalkOptions {
  /** Follow only the first parent of each commit. */
  readonly firstParent?: boolean;
  /** Leave out these commits and everything they reach. */
  readonly hide?: readonly string[];
}

/** History newest first (committer time, ties by id), each commit once. */
export function walk(store: ObjectStore, starts: readonly string[], options: WalkOptions = {}): string[] {
  const hidden = new Set<string>();
  for (const id of options.hide ?? []) {
    for (const ancestor of ancestors(store, id)) {
      hidden.add(ancestor);
    }
  }
  const cache = new Map<string, number>();
  const queue = [...new Set(starts)].filter((id) => !hidden.has(id));
  const seen = new Set(queue);
  const out: string[] = [];
  while (queue.length > 0) {
    queue.sort((x, y) => commitTime(store, cache, y) - commitTime(store, cache, x) || (x < y ? -1 : 1));
    const id = queue.shift() as string;
    out.push(id);
    const parents = store.commit(id).parents;
    for (const parent of options.firstParent === true ? parents.slice(0, 1) : parents) {
      if (!seen.has(parent) && !hidden.has(parent)) {
        seen.add(parent);
        queue.push(parent);
      }
    }
  }
  return out;
}
