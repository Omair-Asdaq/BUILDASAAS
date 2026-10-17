import { GitError } from '../errors.js';
import { isObjectId } from '../util/hash.js';
import type { Clock } from '../util/clock.js';

export interface ReflogEntry {
  readonly old: string | null;
  readonly new: string | null;
  readonly message: string;
  readonly time: number;
}

/** Refs outside `refs/` that commands set while they work. */
export const SPECIAL_REFS = ['ORIG_HEAD', 'MERGE_HEAD', 'CHERRY_PICK_HEAD'] as const;

export type HeadState = { readonly symbolic: string } | { readonly detached: string };

/** Whether a short branch or tag name is allowed (git's rules, briefly). */
export function checkRefName(name: string): void {
  if (
    name === '' ||
    name === '@' ||
    name.startsWith('-') ||
    name.startsWith('/') ||
    name.endsWith('/') ||
    name.endsWith('.') ||
    name.endsWith('.lock') ||
    name.includes('..') ||
    name.includes('//') ||
    name.includes('@{') ||
    /[\s~^:?*[\\\x00-\x1f\x7f]/.test(name) ||
    name.split('/').some((part) => part.startsWith('.'))
  ) {
    throw new GitError('invalid_ref', `'${name}' is not a valid ref name`);
  }
}

/** Branches, tags, HEAD and the special refs, each change logged. */
export class Refs {
  private readonly refs = new Map<string, string>();
  private headState: HeadState;
  private readonly logs = new Map<string, ReflogEntry[]>();

  constructor(
    private readonly clock: Clock,
    initialBranch = 'main',
  ) {
    this.headState = { symbolic: `refs/heads/${initialBranch}` };
  }

  private log(name: string, old: string | null, next: string | null, message: string): void {
    const entries = this.logs.get(name) ?? [];
    entries.push({ old, new: next, message, time: this.clock.now() });
    this.logs.set(name, entries);
  }

  get(name: string): string | undefined {
    return this.refs.get(name);
  }

  /**
   * Points a ref at a commit. With `expected`, the ref must currently hold that value (`null`: must not
   * exist), or the update is refused as stale.
   */
  set(name: string, id: string, message: string, expected?: string | null): void {
    if (!name.startsWith('refs/') && !(SPECIAL_REFS as readonly string[]).includes(name)) {
      throw new GitError('invalid_ref', `'${name}' is not a ref`);
    }
    if (!isObjectId(id)) {
      throw new GitError('invalid_ref', `'${id}' is not an object id`);
    }
    const current = this.refs.get(name);
    if (expected !== undefined && (current ?? null) !== expected) {
      throw new GitError('stale_ref', `${name} moved: expected ${expected ?? 'nothing'}, found ${current ?? 'nothing'}`);
    }
    this.refs.set(name, id);
    this.log(name, current ?? null, id, message);
  }

  delete(name: string, message = 'delete'): boolean {
    const current = this.refs.get(name);
    if (current === undefined) {
      return false;
    }
    this.refs.delete(name);
    this.log(name, current, null, message);
    return true;
  }

  /** Refs under a prefix, by name. */
  list(prefix: string): [string, string][] {
    return [...this.refs].filter(([name]) => name.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }

  head(): HeadState {
    return this.headState;
  }

  /** The commit HEAD names, if any (an unborn branch has none). */
  headCommit(): string | undefined {
    return 'detached' in this.headState ? this.headState.detached : this.refs.get(this.headState.symbolic);
  }

  /** The short name of the current branch, or null when HEAD is detached. */
  currentBranch(): string | null {
    return 'symbolic' in this.headState ? this.headState.symbolic.replace(/^refs\/heads\//, '') : null;
  }

  attachHead(branch: string, message: string): void {
    const old = this.headCommit() ?? null;
    this.headState = { symbolic: `refs/heads/${branch}` };
    this.log('HEAD', old, this.headCommit() ?? null, message);
  }

  detachHead(id: string, message: string): void {
    const old = this.headCommit() ?? null;
    this.headState = { detached: id };
    this.log('HEAD', old, id, message);
  }

  /** Moves whatever HEAD names to a commit: the current branch, or HEAD itself when detached. */
  updateHead(id: string, message: string): void {
    const old = this.headCommit() ?? null;
    if ('symbolic' in this.headState) {
      this.set(this.headState.symbolic, id, message);
    } else {
      this.headState = { detached: id };
    }
    this.log('HEAD', old, id, message);
  }

  /** A ref's log, newest first. */
  reflog(name: string): ReflogEntry[] {
    return [...(this.logs.get(name) ?? [])].reverse();
  }
}
