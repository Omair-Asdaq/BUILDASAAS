import { GitError } from '../errors.js';
import { comparePaths } from '../paths.js';
import type { ObjectStore } from './store.js';
import { TREE_MODE } from './types.js';
import type { FileVersion, TreeEntry } from './types.js';

/** The tree a set of files makes, nested by directory; returns the root tree's id. */
export function writeTree(store: ObjectStore, files: ReadonlyMap<string, FileVersion>): string {
  interface Dir {
    readonly files: Map<string, FileVersion>;
    readonly dirs: Map<string, Dir>;
  }
  const root: Dir = { files: new Map(), dirs: new Map() };
  for (const [path, version] of files) {
    const segments = path.split('/');
    let dir = root;
    for (const segment of segments.slice(0, -1)) {
      if (dir.files.has(segment)) {
        throw new GitError('invalid_path', `${path}: ${segment} is a file`);
      }
      let next = dir.dirs.get(segment);
      if (next === undefined) {
        next = { files: new Map(), dirs: new Map() };
        dir.dirs.set(segment, next);
      }
      dir = next;
    }
    const name = segments[segments.length - 1] as string;
    if (dir.dirs.has(name)) {
      throw new GitError('invalid_path', `${path} is a directory`);
    }
    dir.files.set(name, version);
  }
  const write = (dir: Dir): string => {
    const entries: TreeEntry[] = [
      ...[...dir.files].map(([name, version]): TreeEntry => ({ name, mode: version.mode, id: version.id })),
      ...[...dir.dirs].map(([name, child]): TreeEntry => ({ name, mode: TREE_MODE, id: write(child) })),
    ].sort((a, b) => comparePaths(a.name, b.name));
    return store.put({ type: 'tree', entries });
  };
  return write(root);
}

/** Every file under a tree, by path, paths sorted. */
export function readTree(store: ObjectStore, treeId: string, prefix = ''): Map<string, FileVersion> {
  const out = new Map<string, FileVersion>();
  for (const entry of store.tree(treeId).entries) {
    const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    if (entry.mode === TREE_MODE) {
      for (const [child, version] of readTree(store, entry.id, path)) {
        out.set(child, version);
      }
    } else {
      out.set(path, { id: entry.id, mode: entry.mode });
    }
  }
  return new Map([...out].sort(([a], [b]) => comparePaths(a, b)));
}

/** The file at a path in a tree, if there is one. */
export function lookup(store: ObjectStore, treeId: string, path: string): FileVersion | undefined {
  let tree = store.tree(treeId);
  const segments = path.split('/');
  for (let index = 0; index < segments.length; index += 1) {
    const entry = tree.entries.find((candidate) => candidate.name === segments[index]);
    if (entry === undefined) {
      return undefined;
    }
    if (index === segments.length - 1) {
      return entry.mode === TREE_MODE ? undefined : { id: entry.id, mode: entry.mode };
    }
    if (entry.mode !== TREE_MODE) {
      return undefined;
    }
    tree = store.tree(entry.id);
  }
  return undefined;
}

export function emptyTree(store: ObjectStore): string {
  return store.put({ type: 'tree', entries: [] });
}
