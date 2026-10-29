import { describe, expect, it } from 'vitest';
import { commitFiles, errorCode, lines, newRepo } from '../testing/fixtures.js';
import { Bisect } from './bisect.js';
import { aheadBehind, branchesContaining, clean, describe as describeRev, grep, shortlog, unreachable, prune } from './tools.js';

describe('stash, blame and cherry-pick', () => {
  it('stashes local changes and brings them back', () => {
    const repo = newRepo();
    commitFiles(repo, { 'a.txt': 'a\n', 'b.txt': 'b\n' }, 'base');
    repo.write('a.txt', 'a, edited\n');
    repo.write('b.txt', 'b, staged\n');
    repo.add(['b.txt']);
    repo.stashPush();
    expect(repo.read('a.txt')).toBe('a\n');
    expect(repo.status()).toMatchObject({ staged: [], unstaged: [] });
    expect(repo.stashList()).toEqual([`stash@{0}: WIP on main: ${repo.head()?.slice(0, 7)} base`]);
    repo.stashPop();
    expect(repo.read('a.txt')).toBe('a, edited\n');
    expect(repo.status()).toMatchObject({ staged: [{ path: 'b.txt', kind: 'modified' }], unstaged: [{ path: 'a.txt', kind: 'modified' }] });
    expect(repo.stashList()).toEqual([]);
    expect(errorCode(() => repo.stashPop())).toBe('empty_stash');
  });

  it('blames each line on the commit that last changed it', () => {
    const repo = newRepo();
    const c1 = commitFiles(repo, { f: lines('one', 'two', 'three') }, 'first');
    const c2 = commitFiles(repo, { f: lines('one', 'TWO', 'three', 'four') }, 'second');
    const c3 = commitFiles(repo, { f: lines('zero', 'one', 'TWO', 'three', 'four') }, 'third');
    expect(repo.blame('f').map((line) => [line.line, line.commit, line.content])).toEqual([
      [1, c3, 'zero\n'],
      [2, c1, 'one\n'],
      [3, c2, 'TWO\n'],
      [4, c1, 'three\n'],
      [5, c2, 'four\n'],
    ]);
  });

  it('picks a commit onto another branch with its message and author', () => {
    const repo = newRepo();
    commitFiles(repo, { f: lines('1', '2', '3', '4', '5', '6', '7', '8', '9', '10') }, 'base');
    repo.checkout('feature', { create: true });
    const fix = commitFiles(repo, { f: lines('1', '2', '3', '4', '5', '6', '7', '8', 'nine', '10'), 'new.txt': 'n\n' }, 'fix nine\n\nwith a body');
    repo.checkout('main');
    const head = commitFiles(repo, { f: lines('one', '2', '3', '4', '5', '6', '7', '8', '9', '10') }, 'one');
    repo.write('f', 'local\n');
    expect(errorCode(() => repo.cherryPick('feature'))).toBe('would_overwrite');
    repo.checkoutPaths(['f']);
    const result = repo.cherryPick('feature');
    expect(result.kind).toBe('picked');
    const picked = repo.store.commit(repo.head() as string);
    expect(picked).toMatchObject({ parents: [head], message: 'fix nine\n\nwith a body\n', author: repo.store.commit(fix).author });
    expect(repo.read('f')).toBe(lines('one', '2', '3', '4', '5', '6', '7', '8', 'nine', '10'));
    expect(repo.read('new.txt')).toBe('n\n');
  });

  it('fast-forwards a branch that is behind, and knows when there is nothing to merge', () => {
    const repo = newRepo();
    const base = commitFiles(repo, { a: 'a\n' }, 'base');
    repo.checkout('feature', { create: true });
    const tip = commitFiles(repo, { a: 'a2\n', b: 'b\n' }, 'feature work');
    repo.checkout('main');
    repo.write('local.txt', 'mine\n');
    expect(repo.merge('feature')).toEqual({ kind: 'fast-forward', commit: tip });
    expect(repo.head()).toBe(tip);
    expect(repo.revParse('ORIG_HEAD')).toBe(base);
    expect(repo.read('b')).toBe('b\n');
    expect(repo.read('local.txt')).toBe('mine\n');
    expect(repo.merge('feature')).toEqual({ kind: 'up-to-date' });
    repo.reset(base, 'hard');
    repo.write('a', 'dirty\n');
    expect(errorCode(() => repo.merge('feature'))).toBe('would_overwrite');
  });
});

describe('tools', () => {
  it('cleans, greps, describes and summarises', () => {
    const repo = newRepo();
    const c1 = commitFiles(repo, { 'a.txt': lines('alpha', 'beta'), '.gitignore': 'build/\n' }, 'first');
    repo.tag('v1.0', c1);
    commitFiles(repo, { 'b.txt': lines('Beta two') }, 'second');
    const c3 = commitFiles(repo, { 'b.txt': lines('Beta three') }, 'third');
    expect(describeRev(repo)).toBe(`v1.0-2-g${c3.slice(0, 7)}`);
    expect(describeRev(repo, 'v1.0')).toBe('v1.0');
    expect(grep(repo, 'beta', { ignoreCase: true }).map((match) => `${match.path}:${match.line}`)).toEqual(['a.txt:2', 'b.txt:1']);
    repo.write('tmp.txt', 't\n');
    repo.write('build/out.js', 'o\n');
    expect(clean(repo, { dryRun: true })).toEqual(['tmp.txt']);
    expect(clean(repo, { ignored: true })).toEqual(['build/out.js', 'tmp.txt']);
    expect(repo.read('tmp.txt')).toBeNull();
    expect(shortlog(repo)).toEqual([{ author: 'Ada Lovelace', subjects: ['first', 'second', 'third'] }]);
    repo.branch('old', c1);
    expect(aheadBehind(repo, 'main', 'old')).toEqual({ ahead: 2, behind: 0 });
    expect(branchesContaining(repo, c1)).toEqual(['main', 'old']);
  });

  it('bisects to the first bad commit and prunes what nothing reaches', () => {
    const repo = newRepo();
    const ids = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => commitFiles(repo, { n: `${n}\n` }, `commit ${n}`));
    const firstBad = ids[5] as string;
    const bisect = new Bisect(repo);
    bisect.markBad(ids[7]);
    bisect.markGood(ids[0]);
    let steps = 0;
    for (let next = bisect.next(); next !== null; next = bisect.next()) {
      steps += 1;
      const n = ids.indexOf(next);
      if (n >= 5) {
        bisect.markBad(next);
      } else {
        bisect.markGood(next);
      }
    }
    expect(bisect.culprit()).toBe(firstBad);
    expect(steps).toBeLessThanOrEqual(3);
    repo.write('loose.txt', 'loose\n');
    repo.add(['loose.txt']);
    repo.rm(['loose.txt'], { cached: true });
    expect(unreachable(repo)).toHaveLength(1);
    expect(prune(repo)).toBe(1);
    expect(unreachable(repo)).toEqual([]);
  });
});
