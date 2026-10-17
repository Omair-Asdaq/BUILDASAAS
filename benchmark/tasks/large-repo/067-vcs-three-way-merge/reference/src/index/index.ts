import { GitError } from '../errors.js';
import type { ObjectStore } from '../objects/store.js';
import { readTree, writeTree } from '../objects/tree.js';
import type { FileVersion } from '../objects/types.js';
import { comparePaths } from '../paths.js';

/** A conflicted path's versions: stage 1 (the base), 2 (ours) and 3 (theirs), those that exist. */
export interface Stages {
  readonly base?: FileVersion;
  readonly ours?: FileVersion;
  readonly theirs?: FileVersion;
}

/** The index: the files the next commit will hold, and the paths a merge left in conflict. */
export class Index {
  private entries = new Map<string, FileVersion>();
  private unmerged = new Map<string, Stages>();

  /** Stages a version of a path, resolving any conflict on it. */
  set(path: string, version: FileVersion): void {
    this.unmerged.delete(path);
    this.entries.set(path, version);
  }

  remove(path: string): boolean {
    const conflicted = this.unmerged.delete(path);
    return this.entries.delete(path) || conflicted;
  }

  get(path: string): FileVersion | undefined {
    return this.entries.get(path);
  }

  has(path: string): boolean {
    return this.entries.has(path) || this.unmerged.has(path);
  }

  /** Every path, conflicted ones included, sorted. */
  paths(): string[] {
    return [...new Set([...this.entries.keys(), ...this.unmerged.keys()])].sort(comparePaths);
  }

  /** Every resolved entry, by path, sorted. */
  files(): Map<string, FileVersion> {
    return new Map([...this.entries].sort(([a], [b]) => comparePaths(a, b)));
  }

  size(): number {
    return this.entries.size;
  }

  /** Puts a path in conflict: its resolved entry goes, its stages stay until it is resolved. */
  setConflict(path: string, stages: Stages): void {
    this.entries.delete(path);
    this.unmerged.set(path, stages);
  }

  stages(path: string): Stages | undefined {
    return this.unmerged.get(path);
  }

  /** The conflicted paths, sorted. */
  conflicts(): string[] {
    return [...this.unmerged.keys()].sort(comparePaths);
  }

  clearConflicts(): void {
    this.unmerged.clear();
  }

  /** Replaces every entry with a tree's files (conflicts are dropped). */
  readTree(store: ObjectStore, treeId: string | null): void {
    this.entries = treeId === null ? new Map() : readTree(store, treeId);
    this.unmerged.clear();
  }

  /** Replaces every entry (conflicts are dropped). */
  replace(files: ReadonlyMap<string, FileVersion>): void {
    this.entries = new Map(files);
    this.unmerged.clear();
  }

  writeTree(store: ObjectStore): string {
    if (this.unmerged.size > 0) {
      throw new GitError('unmerged_paths', `unmerged paths: ${this.conflicts().join(', ')}`);
    }
    if (this.entries.size === 0) {
      return store.put({ type: 'tree', entries: [] });
    }
    try {
      return writeTree(store, this.entries);
    } catch (error) {
      throw error instanceof GitError ? error : new GitError('invalid_path', String(error));
    }
  }
}
