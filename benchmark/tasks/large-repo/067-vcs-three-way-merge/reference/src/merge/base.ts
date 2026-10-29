import { mergeBases } from '../history/graph.js';
import type { ObjectStore } from '../objects/store.js';
import { emptyTree, readTree, writeTree } from '../objects/tree.js';
import type { FileVersion } from '../objects/types.js';
import type { ConflictStyle } from './lines.js';
import { mergeTrees } from './trees.js';

/**
 * The commit two commits are merged over: their merge base, or, when they have several, a virtual commit
 * made by merging those (recursively, oldest first) and keeping whatever text that gives; null for none.
 */
export function mergeBaseCommit(store: ObjectStore, a: string, b: string, style: ConflictStyle): string | null {
  const bases = mergeBases(store, a, b);
  if (bases.length === 0) {
    return null;
  }
  let current = bases[0] as string;
  for (const next of bases.slice(1)) {
    const inner = mergeBaseCommit(store, current, next, style);
    const innerFiles = inner === null ? new Map<string, FileVersion>() : readTree(store, store.commit(inner).tree);
    const result = mergeTrees(
      store,
      innerFiles,
      readTree(store, store.commit(current).tree),
      readTree(store, store.commit(next).tree),
      { ours: 'Temporary merge branch 1', base: 'merged common ancestors', theirs: 'Temporary merge branch 2' },
      style,
    );
    const files = new Map(result.files);
    for (const conflict of result.conflicts) {
      files.set(conflict.path, conflict.working);
    }
    const tree = files.size === 0 ? emptyTree(store) : writeTree(store, files);
    const left = store.commit(current);
    const right = store.commit(next);
    const signature = { ...left.committer, time: Math.max(left.committer.time, right.committer.time) };
    current = store.put({ type: 'commit', tree, parents: [current, next], author: signature, committer: signature, message: 'merged common ancestors\n' });
  }
  return current;
}

export function mergeBaseFiles(store: ObjectStore, a: string, b: string, style: ConflictStyle): Map<string, FileVersion> {
  const base = mergeBaseCommit(store, a, b, style);
  return base === null ? new Map() : readTree(store, store.commit(base).tree);
}
