import { describe, expect, it } from 'vitest';
import { commitFiles, errorCode, newRepo } from '../testing/fixtures.js';
import { formatStatus } from './status.js';

describe('the working tree, the index and commits', () => {
  it('commits staged files and reports status', () => {
    const repo = newRepo();
    repo.write('a.txt', 'one\n');
    repo.write('notes.log', 'x\n');
    repo.write('.gitignore', '*.log\n');
    expect(repo.status()).toMatchObject({ branch: 'main', head: undefined, staged: [], untracked: ['.gitignore', 'a.txt'] });
    repo.add(['.']);
    expect(repo.status().staged).toEqual([
      { path: '.gitignore', kind: 'added' },
      { path: 'a.txt', kind: 'added' },
    ]);
    const first = repo.commit('first');
    expect(repo.head()).toBe(first);
    expect(repo.store.commit(first)).toMatchObject({ parents: [], message: 'first\n', author: { name: 'Ada Lovelace', email: 'ada@example.com' } });
    repo.write('a.txt', 'two\n');
    repo.remove('.gitignore');
    repo.write('b.txt', 'b\n');
    const state = repo.status();
    expect(state).toMatchObject({
      staged: [],
      unstaged: [
        { path: '.gitignore', kind: 'deleted' },
        { path: 'a.txt', kind: 'modified' },
      ],
      untracked: ['b.txt', 'notes.log'],
    });
    expect(formatStatus(state)).toBe(
      ['On branch main', '', 'Changes not staged for commit:', '\tdeleted:    .gitignore', '\tmodified:   a.txt', '', 'Untracked files:', '\tb.txt', '\tnotes.log'].join('\n'),
    );
    expect(errorCode(() => repo.commit('nothing'))).toBe('nothing_to_commit');
    expect(errorCode(() => repo.add(['missing.txt']))).toBe('invalid_path');
  });

  it('moves between branches and carries local changes that do not collide', () => {
    const repo = newRepo();
    commitFiles(repo, { 'a.txt': 'a\n', 'b.txt': 'b\n' }, 'base');
    repo.branch('feature');
    repo.checkout('feature');
    commitFiles(repo, { 'a.txt': 'a2\n' }, 'change a');
    repo.checkout('main');
    expect(repo.read('a.txt')).toBe('a\n');
    repo.write('b.txt', 'local\n');
    repo.checkout('feature');
    expect(repo.read('b.txt')).toBe('local\n');
    expect(repo.read('a.txt')).toBe('a2\n');
    repo.write('a.txt', 'mine\n');
    expect(errorCode(() => repo.checkout('main'))).toBe('would_overwrite');
    repo.checkout('main', { force: true });
    expect(repo.read('a.txt')).toBe('a\n');
    expect(repo.read('b.txt')).toBe('local\n');
    repo.checkout(repo.revParse('feature'));
    expect(repo.currentBranch()).toBeNull();
    expect(repo.branches().map((branch) => [branch.name, branch.current])).toEqual([
      ['feature', false],
      ['main', false],
    ]);
  });

  it('resets softly, mixed and hard, remembering ORIG_HEAD', () => {
    const repo = newRepo();
    const c1 = commitFiles(repo, { a: '1\n' }, 'one');
    const c2 = commitFiles(repo, { a: '2\n' }, 'two');
    repo.reset('HEAD~1', 'soft');
    expect(repo.head()).toBe(c1);
    expect(repo.revParse('ORIG_HEAD')).toBe(c2);
    expect(repo.status().staged).toEqual([{ path: 'a', kind: 'modified' }]);
    repo.reset(c2);
    expect(repo.status()).toMatchObject({ staged: [], unstaged: [] });
    repo.write('a', 'dirty\n');
    repo.write('new.txt', 'n\n');
    repo.reset('HEAD~1', 'hard');
    expect(repo.read('a')).toBe('1\n');
    expect(repo.read('new.txt')).toBe('n\n');
    expect(repo.status()).toMatchObject({ staged: [], unstaged: [], untracked: ['new.txt'] });
  });

  it('stages deletions, moves files and restores them', () => {
    const repo = newRepo();
    commitFiles(repo, { 'src/a.ts': 'a\n', 'src/b.ts': 'b\n', 'run.sh': 'go\n' }, 'base');
    repo.rm(['src/b.ts']);
    expect(repo.read('src/b.ts')).toBeNull();
    repo.restore(['src/b.ts'], { staged: true });
    repo.restore(['src/b.ts']);
    expect(repo.read('src/b.ts')).toBe('b\n');
    expect(repo.status()).toMatchObject({ staged: [], unstaged: [] });
    repo.mv('src', 'lib');
    expect(repo.index.paths()).toEqual(['lib/a.ts', 'lib/b.ts', 'run.sh']);
    expect(repo.read('lib/a.ts')).toBe('a\n');
    repo.worktree.setExecutable('run.sh', true);
    repo.add(['run.sh']);
    expect(repo.status().staged).toEqual([
      { path: 'lib/a.ts', kind: 'added' },
      { path: 'lib/b.ts', kind: 'added' },
      { path: 'run.sh', kind: 'mode changed' },
      { path: 'src/a.ts', kind: 'deleted' },
      { path: 'src/b.ts', kind: 'deleted' },
    ]);
    const id = repo.commit('reorganise', { allowEmpty: false });
    expect(repo.filesOf(id).get('run.sh')?.mode).toBe('100755');
  });
});
