import { Config } from '../config/config.js';
import { log } from '../history/log.js';
import type { LogEntry } from '../history/log.js';
import { revParse } from '../history/revparse.js';
import { Index } from '../index/index.js';
import { ObjectStore } from '../objects/store.js';
import { readTree } from '../objects/tree.js';
import type { FileVersion, Signature } from '../objects/types.js';
import { Refs } from '../refs/refs.js';
import { systemClock } from '../util/clock.js';
import type { Clock } from '../util/clock.js';
import { WorkTree } from '../worktree/worktree.js';
import { blame } from './blame.js';
import type { BlameLine } from './blame.js';
import { createBranch, createTag, deleteBranch, deleteTag, listBranches, renameBranch } from './branches.js';
import type { BranchInfo } from './branches.js';
import { checkoutStage } from '../merge/apply.js';
import { cherryPick, cherryPickAbort } from './cherry-pick.js';
import type { PickResult } from './cherry-pick.js';
import { commit } from './commit.js';
import type { CommitOptions } from './commit.js';
import { diff, show } from './diff-show.js';
import type { DiffOptions } from './diff-show.js';
import { merge, mergeAbort, mergeContinue } from './merge.js';
import { move, restore } from './move.js';
import type { MergeOptions, MergeResult } from './merge.js';
import { reset } from './reset.js';
import type { ResetMode } from './reset.js';
import { add, rm } from './stage.js';
import { stashApply, stashDrop, stashList, stashPush } from './stash.js';
import type { StashEntry } from './stash.js';
import { status } from './status.js';
import type { Status } from './status.js';
import { checkout, checkoutPaths } from './switch.js';
import type { CheckoutOptions } from './switch.js';

export interface RepositoryOptions {
  readonly clock?: Clock;
  /** The branch HEAD starts on. */
  readonly branch?: string;
  /** Configuration text, in git's format. */
  readonly config?: string;
}

export interface RepoLogOptions {
  /** Where to start (HEAD by default); `a..b` lists what `b` has that `a` does not. */
  readonly rev?: string;
  readonly firstParent?: boolean;
  readonly max?: number;
  readonly path?: string;
}

/** A repository: objects, refs, the index, the working tree and configuration, with the commands on top. */
export class Repository {
  readonly store = new ObjectStore();
  readonly index = new Index();
  readonly worktree = new WorkTree();
  readonly refs: Refs;
  readonly config: Config;
  readonly clock: Clock;
  readonly stashes: StashEntry[] = [];
  /** The message the merge in progress commits with. */
  mergeMessage: string | null = null;

  private constructor(options: RepositoryOptions) {
    this.clock = options.clock ?? systemClock;
    this.refs = new Refs(this.clock, options.branch ?? 'main');
    this.config = Config.parse(options.config ?? '');
  }

  static init(options: RepositoryOptions = {}): Repository {
    return new Repository(options);
  }

  write(path: string, content: string, executable?: boolean): void {
    this.worktree.write(path, content, executable);
  }

  read(path: string): string | null {
    return this.worktree.read(path) ?? null;
  }

  remove(path: string): boolean {
    return this.worktree.remove(path);
  }

  head(): string | undefined {
    return this.refs.headCommit();
  }

  currentBranch(): string | null {
    return this.refs.currentBranch();
  }

  filesOf(commitId: string): Map<string, FileVersion> {
    return readTree(this.store, this.store.commit(commitId).tree);
  }

  headFiles(): Map<string, FileVersion> {
    const head = this.head();
    return head === undefined ? new Map() : this.filesOf(head);
  }

  signature(): Signature {
    return {
      name: this.config.get('user.name') ?? 'Unknown',
      email: this.config.get('user.email') ?? 'unknown@example.com',
      time: this.clock.now(),
      zone: '+0000',
    };
  }

  revParse(expr: string): string {
    return revParse(this.store, this.refs, expr);
  }

  /** A revision that must name a commit. */
  resolveCommit(expr: string): string {
    const id = this.revParse(expr);
    this.store.commit(id);
    return id;
  }

  add(paths: readonly string[]): void {
    add(this, paths);
  }

  rm(paths: readonly string[], options: { cached?: boolean } = {}): void {
    rm(this, paths, options.cached === true);
  }

  commit(message?: string, options: CommitOptions = {}): string {
    return commit(this, message, options);
  }

  status(): Status {
    return status(this);
  }

  diff(options: DiffOptions = {}): string {
    return diff(this, options);
  }

  show(rev = 'HEAD'): string {
    return show(this, rev);
  }

  log(options: RepoLogOptions = {}): LogEntry[] {
    const rev = options.rev ?? 'HEAD';
    const range = /^(.*)\.\.(.*)$/.exec(rev);
    if (range === null && rev === 'HEAD' && this.head() === undefined) {
      return [];
    }
    const starts = range === null ? [this.resolveCommit(rev)] : [this.resolveCommit(range[2] || 'HEAD')];
    const hide = range === null ? [] : [this.resolveCommit(range[1] || 'HEAD')];
    return log(this.store, { starts, hide, firstParent: options.firstParent, max: options.max, path: options.path });
  }

  branch(name: string, start = 'HEAD', force = false): string {
    return createBranch(this, name, start, force);
  }

  deleteBranch(name: string, force = false): void {
    deleteBranch(this, name, force);
  }

  renameBranch(from: string, to: string): void {
    renameBranch(this, from, to);
  }

  branches(): BranchInfo[] {
    return listBranches(this);
  }

  tag(name: string, rev = 'HEAD'): string {
    return createTag(this, name, rev);
  }

  deleteTag(name: string): void {
    deleteTag(this, name);
  }

  tags(): string[] {
    return this.refs.list('refs/tags/').map(([ref]) => ref.slice('refs/tags/'.length));
  }

  checkout(target: string, options: CheckoutOptions = {}): void {
    checkout(this, target, options);
  }

  checkoutPaths(paths: readonly string[], rev?: string): void {
    checkoutPaths(this, paths, rev);
  }

  mv(from: string, to: string, force = false): void {
    move(this, from, to, force);
  }

  restore(paths: readonly string[], options: { staged?: boolean; source?: string } = {}): void {
    restore(this, paths, options);
  }

  reset(rev = 'HEAD', mode: ResetMode = 'mixed'): void {
    reset(this, rev, mode);
  }

  stashPush(message?: string): StashEntry {
    return stashPush(this, message);
  }

  stashApply(n = 0): void {
    stashApply(this, n);
  }

  stashPop(n = 0): void {
    stashApply(this, n);
    stashDrop(this, n);
  }

  stashDrop(n = 0): void {
    stashDrop(this, n);
  }

  stashList(): string[] {
    return stashList(this);
  }

  blame(path: string, rev = 'HEAD'): BlameLine[] {
    return blame(this, path, rev);
  }

  cherryPick(rev: string): PickResult {
    return cherryPick(this, rev);
  }

  merge(branch: string, options: MergeOptions = {}): MergeResult {
    return merge(this, branch, options);
  }

  mergeContinue(): string {
    return mergeContinue(this);
  }

  mergeAbort(): void {
    mergeAbort(this);
  }

  cherryPickAbort(): void {
    cherryPickAbort(this);
  }

  checkoutStage(path: string, side: 'ours' | 'theirs'): void {
    checkoutStage(this, path, side);
  }
}
