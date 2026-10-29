// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { GitError, abbreviate, mergeBases, runCli, writeTree } from '../snapshot/src/index.js';
import type { Repository } from '../snapshot/src/index.js';
import { USER, commitFiles, lines, newRepo } from '../snapshot/src/testing/fixtures.js';

type Files = Readonly<Record<string, string | null>>;

/** `base` on main; `theirs` committed on feature; `ours` committed on main; HEAD on main. */
function diverge(base: Files, ours: Files, theirs: Files, config = '') {
  const repo = newRepo({ config: USER + config });
  const baseId = commitFiles(repo, base, 'base');
  repo.checkout('feature', { create: true });
  const theirsId = commitFiles(repo, theirs, 'theirs');
  repo.checkout('main');
  const oursId = commitFiles(repo, ours, 'ours');
  return { repo, baseId, oursId, theirsId };
}

function code(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof GitError) {
      return error.code;
    }
    throw error;
  }
  return undefined;
}

const FIVE = lines('1', '2', '3', '4', '5');

describe('three-way merges', () => {
  it('commits a clean merge with both parents, and log shows it once', () => {
    const { repo, baseId, oursId, theirsId } = diverge(
      { 'a.txt': lines('1', '2', '3', '4', '5', '6'), 'b.txt': 'b\n' },
      { 'a.txt': lines('one', '2', '3', '4', '5', '6') },
      { 'a.txt': lines('1', '2', '3', '4', '5', 'six'), 'c.txt': 'c\n' },
    );
    const result = repo.merge('feature');
    expect(result.kind).toBe('merge');
    const merged = repo.head() as string;
    expect(result).toEqual({ kind: 'merge', commit: merged });
    expect(repo.store.commit(merged)).toMatchObject({ parents: [oursId, theirsId], message: "Merge branch 'feature'\n" });
    expect(repo.read('a.txt')).toBe(lines('one', '2', '3', '4', '5', 'six'));
    expect(repo.read('c.txt')).toBe('c\n');
    expect(repo.status()).toMatchObject({ staged: [], unstaged: [], untracked: [], merging: false, unmerged: [] });
    expect(repo.log().map((entry) => entry.id)).toEqual([merged, oursId, theirsId, baseId]);
    expect(repo.log({ firstParent: true }).map((entry) => entry.id)).toEqual([merged, oursId, baseId]);
    expect(repo.currentBranch()).toBe('main');
  });

  it('merges without fast-forwarding when asked, and only fast-forwards when told to', () => {
    const repo = newRepo();
    const base = commitFiles(repo, { a: 'a\n' }, 'base');
    repo.checkout('feature', { create: true });
    const tip = commitFiles(repo, { b: 'b\n' }, 'b');
    repo.checkout('main');
    const result = repo.merge('feature', { noFastForward: true, message: 'Bring in b' });
    expect(result.kind).toBe('merge');
    expect(repo.store.commit(repo.head() as string)).toMatchObject({ parents: [base, tip], message: 'Bring in b\n' });
    const other = diverge({ a: 'a\n' }, { b: 'b\n' }, { c: 'c\n' });
    expect(code(() => other.repo.merge('feature', { fastForwardOnly: true }))).toBe('not_fast_forward');
    expect(other.repo.head()).toBe(other.oursId);
  });

  it('combines changes that do not touch and takes identical changes once', () => {
    const { repo } = diverge(
      { f: lines('a', 'b', 'c', 'd', 'e', 'f', 'g') },
      { f: lines('a', 'B', 'c', 'd', 'e', 'F', 'g') },
      { f: lines('a', 'b', 'c', 'D', 'e', 'F', 'g', 'h') },
    );
    expect(repo.merge('feature').kind).toBe('merge');
    expect(repo.read('f')).toBe(lines('a', 'B', 'c', 'D', 'e', 'F', 'g', 'h'));
  });

  it('writes conflicts with markers, keeping shared lines outside them', () => {
    const { repo } = diverge({ f: FIVE }, { f: lines('1', 'two', 'three-ours', '4', '5') }, { f: lines('1', 'two', 'three-theirs', '4', '5') });
    const before = repo.head();
    expect(repo.merge('feature')).toEqual({ kind: 'conflict', conflicts: ['f'] });
    expect(repo.head()).toBe(before);
    expect(repo.read('f')).toBe(lines('1', 'two', '<<<<<<< HEAD', 'three-ours', '=======', 'three-theirs', '>>>>>>> feature', '4', '5'));
  });

  it('shows the base in diff3 style, without moving lines out', () => {
    const { repo } = diverge({ f: FIVE }, { f: lines('1', 'two', 'three-ours', '4', '5') }, { f: lines('1', 'two', 'three-theirs', '4', '5') }, '[merge]\n\tconflictStyle = diff3\n');
    expect(repo.merge('feature').kind).toBe('conflict');
    expect(repo.read('f')).toBe(lines('1', '<<<<<<< HEAD', 'two', 'three-ours', '||||||| base', '2', '3', '=======', 'two', 'three-theirs', '>>>>>>> feature', '4', '5'));
  });

  it('treats touching changes and insertions at one place as conflicts', () => {
    const touching = diverge({ f: lines('a', 'b', 'c', 'd') }, { f: lines('a', 'B', 'c', 'd') }, { f: lines('a', 'b', 'C', 'd') });
    expect(touching.repo.merge('feature').kind).toBe('conflict');
    expect(touching.repo.read('f')).toBe(lines('a', '<<<<<<< HEAD', 'B', 'c', '=======', 'b', 'C', '>>>>>>> feature', 'd'));
    const apart = diverge({ f: lines('a', 'b', 'c', 'd', 'e') }, { f: lines('a', 'B', 'c', 'd', 'e') }, { f: lines('a', 'b', 'c', 'D', 'e') });
    expect(apart.repo.merge('feature').kind).toBe('merge');
    expect(apart.repo.read('f')).toBe(lines('a', 'B', 'c', 'D', 'e'));
    const inserts = diverge({ f: lines('a') }, { f: lines('a', 'ours') }, { f: lines('a', 'theirs') });
    expect(inserts.repo.merge('feature').kind).toBe('conflict');
    expect(inserts.repo.read('f')).toBe(lines('a', '<<<<<<< HEAD', 'ours', '=======', 'theirs', '>>>>>>> feature'));
    const same = diverge({ f: lines('a') }, { f: lines('a', 'same'), g: 'g\n' }, { f: lines('a', 'same') });
    expect(same.repo.merge('feature').kind).toBe('merge');
    expect(same.repo.read('f')).toBe(lines('a', 'same'));
  });
});

describe('trees', () => {
  it('takes deletions and identical additions, and merges files added on both sides against nothing', () => {
    const { repo } = diverge(
      { x: 'x\n', y: 'y\n', keep: 'k\n' },
      { x: null, both: lines('shared', 'ours'), same: 's\n' },
      { y: null, both: lines('shared', 'theirs'), same: 's\n' },
    );
    expect(repo.merge('feature')).toEqual({ kind: 'conflict', conflicts: ['both'] });
    expect(repo.read('x')).toBeNull();
    expect(repo.read('y')).toBeNull();
    expect(repo.read('same')).toBe('s\n');
    expect(repo.read('both')).toBe(lines('shared', '<<<<<<< HEAD', 'ours', '=======', 'theirs', '>>>>>>> feature'));
    expect(repo.status().unmerged).toEqual([{ path: 'both', kind: 'both added' }]);
    expect(repo.index.has('x')).toBe(false);
    expect(repo.index.get('same')).toBeDefined();
  });

  it('keeps the changed side of a modify/delete conflict, and never merges binary files by lines', () => {
    const { repo } = diverge(
      { m: 'm\n', n: 'n\n', bin: 'a\u0000b\n' },
      { m: 'm, changed by us\n', n: null, bin: 'a\u0000ours\n' },
      { m: null, n: 'n, changed by them\n', bin: 'a\u0000theirs\n' },
    );
    expect(repo.merge('feature')).toEqual({ kind: 'conflict', conflicts: ['bin', 'm', 'n'] });
    expect(repo.read('m')).toBe('m, changed by us\n');
    expect(repo.read('n')).toBe('n, changed by them\n');
    expect(repo.read('bin')).toBe('a\u0000ours\n');
    expect(repo.status().unmerged).toEqual([
      { path: 'bin', kind: 'both modified' },
      { path: 'm', kind: 'deleted by them' },
      { path: 'n', kind: 'deleted by us' },
    ]);
  });

  it('merges the executable bit like contents', () => {
    const repo = newRepo();
    commitFiles(repo, { 'run.sh': lines('echo 1', 'echo 2', 'echo 3') }, 'base');
    repo.checkout('feature', { create: true });
    repo.worktree.setExecutable('run.sh', true);
    repo.add(['run.sh']);
    repo.commit('make it executable');
    repo.checkout('main');
    commitFiles(repo, { 'run.sh': lines('echo one', 'echo 2', 'echo 3') }, 'edit');
    expect(repo.merge('feature').kind).toBe('merge');
    expect(repo.filesOf(repo.head() as string).get('run.sh')?.mode).toBe('100755');
    expect(repo.read('run.sh')).toBe(lines('echo one', 'echo 2', 'echo 3'));
  });
});

describe('conflict state', () => {
  function conflicted(): Repository {
    const { repo } = diverge({ f: FIVE, g: 'g\n', h: 'h\n' }, { f: lines('1', 'ours', '3', '4', '5'), g: 'g ours\n', h: 'h ours\n' }, { f: lines('1', 'theirs', '3', '4', '5'), g: 'g theirs\n', h: null });
    expect(repo.merge('feature')).toEqual({ kind: 'conflict', conflicts: ['f', 'g', 'h'] });
    return repo;
  }

  it('keeps stages in the index and reports unmerged paths until they are resolved', () => {
    const repo = conflicted();
    repo.write('untracked.txt', 'u\n');
    const state = repo.status();
    expect(state).toMatchObject({ merging: true, staged: [], unstaged: [], untracked: ['untracked.txt'] });
    expect(state.unmerged).toEqual([
      { path: 'f', kind: 'both modified' },
      { path: 'g', kind: 'both modified' },
      { path: 'h', kind: 'deleted by them' },
    ]);
    expect(repo.index.conflicts()).toEqual(['f', 'g', 'h']);
    expect(code(() => repo.commit('too early'))).toBe('unmerged_paths');
    repo.checkoutStage('g', 'theirs');
    expect(repo.read('g')).toBe('g theirs\n');
    repo.checkoutStage('g', 'ours');
    expect(repo.read('g')).toBe('g ours\n');
    repo.write('f', lines('1', 'both', '3', '4', '5'));
    repo.add(['f', 'g']);
    repo.rm(['h']);
    expect(repo.index.conflicts()).toEqual([]);
    expect(repo.status()).toMatchObject({ merging: true, unmerged: [], staged: [{ path: 'f', kind: 'modified' }, { path: 'h', kind: 'deleted' }] });
    const ours = repo.head();
    const merged = repo.mergeContinue();
    expect(repo.store.commit(merged)).toMatchObject({ parents: [ours, repo.revParse('feature')], message: "Merge branch 'feature'\n" });
    expect(repo.status()).toMatchObject({ merging: false, unmerged: [], staged: [], unstaged: [] });
    expect(code(() => repo.mergeContinue())).toBe('no_merge');
  });

  it('finishes with commit, or aborts back to HEAD leaving untracked files alone', () => {
    const repo = conflicted();
    repo.write('f', lines('1', 'both', '3', '4', '5'));
    repo.add(['f', 'g', 'h']);
    const id = repo.commit();
    expect(repo.store.commit(id).parents).toHaveLength(2);
    const again = conflicted();
    const head = again.head();
    again.write('untracked.txt', 'u\n');
    expect(code(() => again.merge('feature'))).toBe('merge_in_progress');
    again.mergeAbort();
    expect(again.head()).toBe(head);
    expect(again.read('f')).toBe(lines('1', 'ours', '3', '4', '5'));
    expect(again.read('h')).toBe('h ours\n');
    expect(again.read('untracked.txt')).toBe('u\n');
    expect(again.status()).toMatchObject({ merging: false, unmerged: [], staged: [], unstaged: [] });
    expect(code(() => again.mergeAbort())).toBe('no_merge');
    expect(again.merge('feature').kind).toBe('conflict');
  });

  it('ends a merge with reset, and refuses checkout during one unless forced', () => {
    const repo = conflicted();
    expect(code(() => repo.checkout('feature'))).toBe('merge_in_progress');
    repo.reset('HEAD', 'hard');
    expect(repo.status()).toMatchObject({ merging: false, unmerged: [], staged: [], unstaged: [] });
    expect(repo.read('g')).toBe('g ours\n');
    expect(repo.merge('feature').kind).toBe('conflict');
    repo.checkout('feature', { force: true });
    expect(repo.status()).toMatchObject({ merging: false, unmerged: [], branch: 'feature' });
    expect(repo.read('g')).toBe('g theirs\n');
  });
});

describe('local changes, merge bases and cherry-pick', () => {
  it('refuses to overwrite local changes on paths the merge changes, and keeps the others', () => {
    const { repo, oursId } = diverge({ a: 'a\n', b: 'b\n' }, { c: 'c\n' }, { a: 'a theirs\n' });
    repo.write('a', 'a local\n');
    expect(code(() => repo.merge('feature'))).toBe('would_overwrite');
    expect(repo.head()).toBe(oursId);
    expect(repo.read('a')).toBe('a local\n');
    repo.checkoutPaths(['a']);
    repo.write('b', 'b local\n');
    expect(repo.merge('feature').kind).toBe('merge');
    expect(repo.read('b')).toBe('b local\n');
    expect(repo.read('a')).toBe('a theirs\n');
  });

  it('merges criss-cross histories over a virtual base of their merge bases', () => {
    const repo = newRepo();
    commitFiles(repo, { f: lines('1', '2', '3') }, 'root');
    repo.checkout('y', { create: true });
    const y1 = commitFiles(repo, { f: lines('1', '2', '3y') }, 'y1');
    repo.checkout('main');
    const x1 = commitFiles(repo, { f: lines('1x', '2', '3') }, 'x1');
    expect(repo.merge('y').kind).toBe('merge');
    repo.checkout('y');
    expect(repo.merge(x1).kind).toBe('merge');
    repo.checkout('main');
    const x3 = commitFiles(repo, { f: lines('1x', '2x', '3y') }, 'x3');
    repo.checkout('y');
    const y3 = commitFiles(repo, { g: 'g\n' }, 'y3');
    repo.checkout('main');
    expect(mergeBases(repo.store, x3, y3)).toEqual([y1, x1]);
    expect(repo.merge('y').kind).toBe('merge');
    expect(repo.read('f')).toBe(lines('1x', '2x', '3y'));
    expect(repo.read('g')).toBe('g\n');
  });

  it('merges unrelated histories over an empty base', () => {
    const repo = newRepo();
    const main = commitFiles(repo, { 'a.txt': 'a\n' }, 'main root');
    const signature = repo.signature();
    const tree = writeTree(repo.store, new Map([['z.txt', { id: repo.store.putBlob('z\n'), mode: '100644' as const }]]));
    const orphan = repo.store.put({ type: 'commit', tree, parents: [], author: signature, committer: signature, message: 'orphan root\n' });
    repo.refs.set('refs/heads/orphan', orphan, 'test');
    expect(mergeBases(repo.store, main, orphan)).toEqual([]);
    expect(repo.merge('orphan').kind).toBe('merge');
    expect(repo.index.paths()).toEqual(['a.txt', 'z.txt']);
  });

  it('cherry-picks as a three-way merge over the commit parent', () => {
    const repo = newRepo();
    commitFiles(repo, { f: lines('1', '2', '3', '4', '5', '6', '7', '8', '9', '10') }, 'base');
    repo.checkout('feature', { create: true });
    const fix = commitFiles(repo, { f: lines('1', '2', '3', '4', '5', '6', '7', '8', 'nine', '10') }, 'fix nine');
    const clash = commitFiles(repo, { f: lines('1', '2', '3', '4', 'five-theirs', '6', '7', '8', 'nine', '10') }, 'change five\n\nbody');
    repo.checkout('main');
    const head = commitFiles(repo, { f: lines('1', '2', '3', '4', '5', '6', 'seven', '8', '9', '10') }, 'seven');
    const picked = repo.cherryPick(fix);
    expect(picked.kind).toBe('picked');
    expect(repo.store.commit(repo.head() as string)).toMatchObject({ parents: [head], message: 'fix nine\n', author: repo.store.commit(fix).author });
    expect(repo.read('f')).toBe(lines('1', '2', '3', '4', '5', '6', 'seven', '8', 'nine', '10'));
    const tip = commitFiles(repo, { f: lines('1', '2', '3', '4', 'five-ours', '6', 'seven', '8', 'nine', '10') }, 'five ours');
    expect(repo.cherryPick(clash)).toEqual({ kind: 'conflict', conflicts: ['f'] });
    expect(repo.read('f')).toBe(lines('1', '2', '3', '4', '<<<<<<< HEAD', 'five-ours', '=======', 'five-theirs', `>>>>>>> ${abbreviate(clash)} (change five)`, '6', 'seven', '8', 'nine', '10'));
    expect(repo.status()).toMatchObject({ cherryPicking: true, merging: false });
    repo.write('f', lines('1', '2', '3', '4', 'five', '6', 'seven', '8', 'nine', '10'));
    repo.add(['f']);
    const done = repo.commit();
    expect(repo.store.commit(done)).toMatchObject({ parents: [tip], message: 'change five\n\nbody\n', author: repo.store.commit(clash).author });
    expect(repo.status()).toMatchObject({ cherryPicking: false });
    expect(repo.cherryPick(clash).kind).toBe('conflict');
    repo.cherryPickAbort();
    expect(repo.read('f')).toBe(lines('1', '2', '3', '4', 'five', '6', 'seven', '8', 'nine', '10'));
    expect(repo.status()).toMatchObject({ cherryPicking: false, unmerged: [] });
    repo.checkout('side', { create: true });
    commitFiles(repo, { s: 's\n' }, 'side');
    repo.checkout('main');
    commitFiles(repo, { m: 'm\n' }, 'main');
    repo.merge('side');
    expect(code(() => repo.cherryPick('HEAD'))).toBe('invalid_args');
  });
});

describe('the command line', () => {
  it('reports conflicts, resolves and continues, and aborts', () => {
    const { repo } = diverge({ f: FIVE, g: 'g\n' }, { f: lines('1', 'ours', '3', '4', '5'), g: 'g ours\n' }, { f: lines('1', 'theirs', '3', '4', '5'), g: 'g theirs\n' });
    const merged = runCli(repo, ['merge', 'feature']);
    expect(merged.exitCode).toBe(1);
    expect(merged.output.split('\n')).toEqual(expect.arrayContaining(['CONFLICT (content): Merge conflict in f', 'CONFLICT (content): Merge conflict in g']));
    const status = runCli(repo, ['status']).output.split('\n');
    expect(status).toEqual(expect.arrayContaining(['Unmerged paths:', '\tboth modified:   f', '\tboth modified:   g']));
    expect(runCli(repo, ['checkout', '--theirs', 'g']).exitCode).toBe(0);
    expect(repo.read('g')).toBe('g theirs\n');
    repo.write('f', FIVE);
    runCli(repo, ['add', 'f', 'g']);
    const done = runCli(repo, ['merge', '--continue']);
    expect(done.exitCode).toBe(0);
    expect(repo.store.commit(repo.head() as string).parents).toHaveLength(2);
    expect(repo.read('g')).toBe('g theirs\n');
    const other = diverge({ f: FIVE }, { f: lines('1', 'ours', '3', '4', '5') }, { f: lines('1', 'theirs', '3', '4', '5') });
    expect(runCli(other.repo, ['merge', 'feature']).exitCode).toBe(1);
    expect(runCli(other.repo, ['merge', '--abort']).exitCode).toBe(0);
    expect(other.repo.read('f')).toBe(lines('1', 'ours', '3', '4', '5'));
    const clean = diverge({ a: 'a\n' }, { b: 'b\n' }, { c: 'c\n' });
    expect(runCli(clean.repo, ['merge', '--no-ff', '-m', 'together', 'feature']).exitCode).toBe(0);
    expect(clean.repo.store.commit(clean.repo.head() as string)).toMatchObject({ message: 'together\n', parents: [clean.oursId, clean.theirsId] });
  });
});
