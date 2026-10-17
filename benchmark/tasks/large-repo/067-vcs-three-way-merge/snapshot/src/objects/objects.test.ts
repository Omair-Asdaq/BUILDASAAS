import { describe, expect, it } from 'vitest';
import { GitError } from '../errors.js';
import { normalizePath } from '../paths.js';
import { checkRefName } from '../refs/refs.js';
import { formatObject, parseObject } from './serialize.js';
import { blobId, ObjectStore } from './store.js';
import { lookup, readTree, writeTree } from './tree.js';
import type { Commit } from './types.js';

describe('objects', () => {
  it('stores objects under the hash of their canonical text', () => {
    const store = new ObjectStore();
    const blob = store.putBlob('hello\n');
    expect(blob).toMatch(/^[0-9a-f]{40}$/);
    expect(store.putBlob('hello\n')).toBe(blob);
    expect(blobId('hello\n')).toBe(blob);
    expect(blobId('hello')).not.toBe(blob);
    expect(store.blob(blob).content).toBe('hello\n');
    expect(() => store.tree(blob)).toThrow(GitError);
    expect(store.expand(blob.slice(0, 6))).toBe(blob);
    const tree = writeTree(
      store,
      new Map([
        ['src/a.ts', { id: blob, mode: '100644' as const }],
        ['run.sh', { id: blob, mode: '100755' as const }],
      ]),
    );
    expect([...readTree(store, tree)]).toEqual([
      ['run.sh', { id: blob, mode: '100755' }],
      ['src/a.ts', { id: blob, mode: '100644' }],
    ]);
    expect(lookup(store, tree, 'src/a.ts')).toEqual({ id: blob, mode: '100644' });
    expect(lookup(store, tree, 'src')).toBeUndefined();
  });

  it('round-trips commits through their text', () => {
    const signature = { name: 'Ada', email: 'ada@example.com', time: 1_700_000_000, zone: '+0100' };
    const commit: Commit = { type: 'commit', tree: 'a'.repeat(40), parents: ['b'.repeat(40), 'c'.repeat(40)], author: signature, committer: signature, message: 'Merge\n\nbody\n' };
    expect(parseObject(formatObject(commit))).toEqual(commit);
    expect(formatObject(commit).split('\n').slice(0, 4)).toEqual(['commit', `tree ${'a'.repeat(40)}`, `parent ${'b'.repeat(40)}`, `parent ${'c'.repeat(40)}`]);
  });

  it('checks paths and ref names', () => {
    expect(normalizePath('./src/a.ts/')).toBe('src/a.ts');
    expect(() => normalizePath('../x')).toThrow(GitError);
    expect(() => normalizePath('src//a.ts')).toThrow(GitError);
    expect(() => normalizePath('.git/config')).toThrow(/inside .git/);
    expect(() => checkRefName('feature/x')).not.toThrow();
    expect(() => checkRefName('a..b')).toThrow(GitError);
    expect(() => checkRefName('x.lock')).toThrow(GitError);
    expect(() => checkRefName('has space')).toThrow(GitError);
  });
});
