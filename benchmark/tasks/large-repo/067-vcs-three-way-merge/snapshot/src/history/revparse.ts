import { GitError } from '../errors.js';
import type { ObjectStore } from '../objects/store.js';
import type { Refs } from '../refs/refs.js';
import { SPECIAL_REFS } from '../refs/refs.js';

function unknown(expr: string): never {
  throw new GitError('unknown_revision', `unknown revision '${expr}'`);
}

/** A name to a commit: HEAD, a special ref, a full ref, a tag, a branch, or an id (abbreviated to 4 or more digits). */
export function resolveName(store: ObjectStore, refs: Refs, name: string): string {
  if (name === 'HEAD' || name === '@') {
    const id = refs.headCommit();
    if (id === undefined) {
      throw new GitError('no_commits', 'HEAD does not point at a commit yet');
    }
    return id;
  }
  if ((SPECIAL_REFS as readonly string[]).includes(name)) {
    return refs.get(name) ?? unknown(name);
  }
  for (const full of [name, `refs/${name}`, `refs/tags/${name}`, `refs/heads/${name}`]) {
    const id = refs.get(full);
    if (id !== undefined) {
      return id;
    }
  }
  if (/^[0-9a-f]{4,40}$/.test(name)) {
    return store.expand(name);
  }
  return unknown(name);
}

/** `name@{n}`: the value a ref had n changes ago. */
function reflogEntry(store: ObjectStore, refs: Refs, name: string, n: number, expr: string): string {
  const ref = name === 'HEAD' || name === '@' || name === '' ? 'HEAD' : refs.get(`refs/heads/${name}`) !== undefined ? `refs/heads/${name}` : name;
  const entry = refs.reflog(ref)[n];
  if (entry === undefined || entry.new === null) {
    return unknown(expr);
  }
  return entry.new;
}

/**
 * Revisions: a name, optionally `@{n}`, then any of `~n` (n first parents back), `^n` (the n-th parent,
 * `^0` the commit itself), `^{commit}` and, last, `^{tree}`.
 */
export function revParse(store: ObjectStore, refs: Refs, expr: string): string {
  const cut = expr.search(/[~^]/);
  let base = cut < 0 ? expr : expr.slice(0, cut);
  const ops = cut < 0 ? '' : expr.slice(cut);
  let id: string;
  const reflog = /^(.*)@\{(\d+)\}$/.exec(base);
  if (reflog !== null) {
    id = reflogEntry(store, refs, reflog[1] as string, Number(reflog[2]), expr);
  } else {
    if (base === '') {
      base = 'HEAD';
    }
    id = resolveName(store, refs, base);
  }
  const pattern = /([~^])(\d+|\{[a-z]*\})?/y;
  let position = 0;
  while (position < ops.length) {
    pattern.lastIndex = position;
    const match = pattern.exec(ops);
    if (match === null) {
      return unknown(expr);
    }
    position = pattern.lastIndex;
    const [, op, arg] = match;
    if (arg !== undefined && arg.startsWith('{')) {
      if (op !== '^') {
        return unknown(expr);
      }
      if (arg === '{tree}') {
        if (position !== ops.length) {
          return unknown(expr);
        }
        return store.commit(id).tree;
      }
      if (arg === '{commit}' || arg === '{}') {
        store.commit(id);
        continue;
      }
      return unknown(expr);
    }
    const n = arg === undefined ? 1 : Number(arg);
    if (op === '~') {
      for (let step = 0; step < n; step += 1) {
        id = store.commit(id).parents[0] ?? unknown(expr);
      }
    } else if (n > 0) {
      id = store.commit(id).parents[n - 1] ?? unknown(expr);
    } else {
      store.commit(id);
    }
  }
  return id;
}
