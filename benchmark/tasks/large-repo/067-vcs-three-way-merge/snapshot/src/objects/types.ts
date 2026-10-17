export type Mode = '100644' | '100755';

export const TREE_MODE = '040000';

export interface Signature {
  readonly name: string;
  readonly email: string;
  /** Seconds since the epoch. */
  readonly time: number;
  /** Offset like `+0000`. */
  readonly zone: string;
}

export interface Blob {
  readonly type: 'blob';
  readonly content: string;
}

export interface TreeEntry {
  readonly name: string;
  readonly mode: Mode | typeof TREE_MODE;
  readonly id: string;
}

export interface Tree {
  readonly type: 'tree';
  readonly entries: readonly TreeEntry[];
}

export interface Commit {
  readonly type: 'commit';
  readonly tree: string;
  readonly parents: readonly string[];
  readonly author: Signature;
  readonly committer: Signature;
  readonly message: string;
}

export type GitObject = Blob | Tree | Commit;

/** A file in a flattened tree or the index: its blob and mode. */
export interface FileVersion {
  readonly id: string;
  readonly mode: Mode;
}

export function sameVersion(a: FileVersion | undefined, b: FileVersion | undefined): boolean {
  return a === undefined || b === undefined ? a === b : a.id === b.id && a.mode === b.mode;
}
