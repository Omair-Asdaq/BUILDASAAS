import { describe, expect, it } from 'vitest';
import { newRepo } from '../testing/fixtures.js';
import { runCli } from './run.js';

describe('cli', () => {
  it('commits, reports and lists history', () => {
    const repo = newRepo();
    repo.write('a.txt', 'a\n');
    expect(runCli(repo, ['status']).output).toBe('On branch main\n\nNo commits yet\n\nUntracked files:\n\ta.txt\n\nnothing added to commit but untracked files present');
    expect(runCli(repo, ['add', 'a.txt'])).toEqual({ exitCode: 0, output: '' });
    const first = runCli(repo, ['commit', '-m', 'first']);
    expect(first.output).toMatch(/^\[main \(root-commit\) [0-9a-f]{7}\] first$/);
    repo.write('a.txt', 'b\n');
    repo.write('c.txt', 'c\n');
    expect(runCli(repo, ['status', '-s']).output).toBe(' M a.txt\n?? c.txt');
    runCli(repo, ['add', '.']);
    expect(runCli(repo, ['commit', '--message=second']).output).toMatch(/^\[main [0-9a-f]{7}\] second$/);
    expect(runCli(repo, ['log', '--oneline']).output.split('\n').map((line) => line.slice(8))).toEqual(['(HEAD -> main) second', 'first']);
    expect(runCli(repo, ['log', '--oneline', '-n1']).output.split('\n')).toHaveLength(1);
    expect(runCli(repo, ['status']).output).toBe('On branch main\n\nnothing to commit, working tree clean');
    expect(runCli(repo, ['diff', 'HEAD~1', 'HEAD', '--stat']).output).toBe(' a.txt | 2 +-\n c.txt | 1 +\n 2 files changed, 2 insertions(+), 1 deletion(-)');
  });

  it('branches, switches and fast-forwards', () => {
    const repo = newRepo();
    repo.write('a', '1\n');
    runCli(repo, ['add', 'a']);
    runCli(repo, ['commit', '-m', 'one']);
    expect(runCli(repo, ['checkout', '-b', 'topic']).output).toBe("Switched to a new branch 'topic'");
    repo.write('a', '2\n');
    runCli(repo, ['commit', '-m', 'two']);
    expect(runCli(repo, ['commit', '-m', 'two'])).toMatchObject({ exitCode: 128, output: 'fatal: nothing to commit' });
    runCli(repo, ['add', 'a']);
    runCli(repo, ['commit', '-m', 'two']);
    expect(runCli(repo, ['branch']).output).toBe('  main\n* topic');
    expect(runCli(repo, ['switch', 'main']).output).toBe("Switched to branch 'main'");
    const merged = runCli(repo, ['merge', 'topic']);
    expect(merged.output).toMatch(/^Updating [0-9a-f]{7}\.\.[0-9a-f]{7}\nFast-forward$/);
    expect(runCli(repo, ['merge', 'topic']).output).toBe('Already up to date.');
    expect(runCli(repo, ['branch', '-d', 'topic']).output).toMatch(/^Deleted branch topic \(was [0-9a-f]{7}\)\.$/);
    expect(runCli(repo, ['rev-parse', 'HEAD']).output).toBe(repo.head());
  });

  it('stashes, configures and reports errors', () => {
    const repo = newRepo();
    repo.write('a', '1\n');
    runCli(repo, ['add', 'a']);
    runCli(repo, ['commit', '-m', 'one']);
    repo.write('a', 'local\n');
    expect(runCli(repo, ['stash']).output).toMatch(/^Saved working directory and index state WIP on main: [0-9a-f]{7} one$/);
    expect(runCli(repo, ['stash', 'list']).output).toMatch(/^stash@\{0\}: WIP on main/);
    expect(runCli(repo, ['stash', 'pop']).output).toBe('Dropped stash@{0}');
    expect(repo.read('a')).toBe('local\n');
    expect(runCli(repo, ['config', 'user.name']).output).toBe('Ada Lovelace');
    runCli(repo, ['config', 'merge.conflictStyle', 'diff3']);
    expect(repo.config.get('merge.conflictstyle')).toBe('diff3');
    expect(runCli(repo, ['config', 'core.missing'])).toEqual({ exitCode: 1, output: '' });
    expect(runCli(repo, ['frobnicate'])).toEqual({ exitCode: 129, output: "fatal: 'frobnicate' is not a command" });
    expect(runCli(repo, ['log', '--graph'])).toEqual({ exitCode: 129, output: 'fatal: log: unknown option --graph' });
    expect(runCli(repo, ['checkout', 'nowhere']).exitCode).toBe(128);
  });
});
