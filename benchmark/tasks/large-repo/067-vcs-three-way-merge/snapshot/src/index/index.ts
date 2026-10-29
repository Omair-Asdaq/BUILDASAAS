import { GitError } from '../errors.js';
import type { ObjectStore } from '../objects/store.js';
import { readTree, writeTree } from '../objects/tree.js';
import type { FileVersion } from '../objects/types.js';
import { comparePaths } from '../paths.js';

/** The index: the files the next commit will hold. */
export class Index {
  private entries = new Map<string, FileVersion>();

  set(path: string, version: FileVersion): void {
    this.entries.set(path, version);
  }

  remove(path: string): boolean {
    return this.entries.delete(path);
  }

  get(path: string): FileVersion | undefined {
    return this.entries.get(path);
  }

  has(path: string): boolean {
    return this.entries.has(path);
  }

  /** Every path, sorted. */
  paths(): string[] {
    return [...this.entries.keys()].sort(comparePaths);
  }

  /** Every entry, by path, sorted. */
  files(): Map<string, FileVersion> {
    return new Map([...this.entries].sort(([a], [b]) => comparePaths(a, b)));
  }

  size(): number {
    return this.entries.size;
  }

  /** Replaces every entry with a tree's files. */
  readTree(store: ObjectStore, treeId: string | null): void {
    this.entries = treeId === null ? new Map() : readTree(store, treeId);
  }

  /** Replaces every entry. */
  replace(files: ReadonlyMap<string, FileVersion>): void {
    this.entries = new Map(files);
  }

  writeTree(store: ObjectStore): string {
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
