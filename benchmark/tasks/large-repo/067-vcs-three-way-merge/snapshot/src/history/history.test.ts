import { describe, expect, it } from 'vitest';
import { decorations } from '../repo/branches.js';
import { commitFiles, errorCode, newRepo } from '../testing/fixtures.js';
import { abbreviate } from '../util/hash.js';
import { ancestors, isAncestor, mergeBase, walk } from './graph.js';
import { formatOneline } from './log.js';

describe('history', () => {
  it('parses revisions', () => {
    const repo = newRepo();
    const c1 = commitFiles(repo, { a: '1\n' }, 'one');
    const c2 = commitFiles(repo, { a: '2\n' }, 'two');
    const c3 = commitFiles(repo, { a: '3\n' }, 'three');
    repo.tag('v1', c1);
    repo.branch('topic', c2);
    expect(repo.revParse('HEAD~2')).toBe(c1);
    expect(repo.revParse('HEAD^')).toBe(c2);
    expect(repo.revParse('@^^')).toBe(c1);
    expect(repo.revParse('v1')).toBe(c1);
    expect(repo.revParse('topic~1')).toBe(c1);
    expect(repo.revParse(c3.slice(0, 7))).toBe(c3);
    expect(repo.revParse('HEAD^{tree}')).toBe(repo.store.commit(c3).tree);
    expect(repo.revParse('HEAD@{1}')).toBe(c2);
    expect(repo.revParse('main@{2}')).toBe(c1);
    expect(errorCode(() => repo.revParse('HEAD~5'))).toBe('unknown_revision');
    expect(errorCode(() => repo.revParse('nope'))).toBe('unknown_revision');
  });

  it('walks history newest first, finds a merge base, and filters by path and range', () => {
    const repo = newRepo();
    const c1 = commitFiles(repo, { 'a.txt': 'a\n' }, 'base');
    repo.branch('feature');
    const c2 = commitFiles(repo, { 'b.txt': 'b\n' }, 'add b');
    repo.checkout('feature');
    const c3 = commitFiles(repo, { 'a.txt': 'a2\n' }, 'change a');
    repo.checkout('main');
    expect(mergeBase(repo.store, c2, c3)).toBe(c1);
    expect(isAncestor(repo.store, c1, c3)).toBe(true);
    expect(isAncestor(repo.store, c2, c3)).toBe(false);
    expect([...ancestors(repo.store, c3)].sort()).toEqual([c1, c3].sort());
    expect(walk(repo.store, [c2, c3])).toEqual([c3, c2, c1]);
    expect(repo.log().map((entry) => entry.subject)).toEqual(['add b', 'base']);
    expect(repo.log({ rev: 'main..feature' }).map((entry) => entry.id)).toEqual([c3]);
    expect(repo.log({ rev: 'feature', path: 'a.txt' }).map((entry) => entry.id)).toEqual([c3, c1]);
    repo.tag('v1', c1);
    expect(formatOneline(repo.log({ rev: 'feature' }), decorations(repo))).toBe(`${abbreviate(c3)} (feature) change a\n${abbreviate(c1)} (tag: v1) base`);
    expect(formatOneline(repo.log(), decorations(repo)).split('\n')[0]).toBe(`${abbreviate(c2)} (HEAD -> main) add b`);
  });
});
