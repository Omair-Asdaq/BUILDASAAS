import { describe, expect, it } from 'vitest';
import type { FileVersion } from '../objects/types.js';
import { applyHunks, parsePatch } from '../patch/patch.js';
import { lines } from '../testing/fixtures.js';
import { diffSequences, lineMapping } from './myers.js';
import { formatStat } from './stat.js';
import { diffFiles } from './tree-diff.js';
import { unifiedDiff } from './unified.js';

describe('diff', () => {
  it('finds a shortest edit script', () => {
    const a = ['a', 'b', 'c', 'a', 'b', 'b', 'a'];
    const b = ['c', 'b', 'a', 'b', 'a', 'c'];
    const ops = diffSequences(a, b);
    const edits = ops.filter((op) => op.kind !== 'equal').reduce((n, op) => n + (op.kind === 'delete' ? op.aEnd - op.aStart : op.bEnd - op.bStart), 0);
    expect(edits).toBe(5);
    const rebuilt = ops.flatMap((op) => (op.kind === 'delete' ? [] : op.kind === 'insert' ? b.slice(op.bStart, op.bEnd) : a.slice(op.aStart, op.aEnd)));
    expect(rebuilt).toEqual(b);
    expect(lineMapping(['x', 'y', 'z'], ['y', 'z', 'w'])).toEqual([-1, 0, 1]);
  });

  it('writes unified diffs with context, and applies them back even when lines moved', () => {
    const before = lines('1', '2', '3', '4', '5', '6', '7', '8', '9', '10');
    const after = lines('1', '2', 'three', '4', '5', '6', '7', '8', '9', '10', '11');
    const diff = unifiedDiff('n.txt', before, after);
    expect(diff).toBe(['--- a/n.txt', '+++ b/n.txt', '@@ -1,6 +1,6 @@', ' 1', ' 2', '-3', '+three', ' 4', ' 5', ' 6', '@@ -8,3 +8,4 @@', ' 8', ' 9', ' 10', '+11', ''].join('\n'));
    const [patch] = parsePatch(diff);
    expect(patch?.oldPath).toBe('n.txt');
    expect(applyHunks(before, patch?.hunks ?? [])).toBe(after);
    expect(applyHunks(`0\n${before}`, patch?.hunks ?? [])).toBe(`0\n${after}`);
    expect(() => applyHunks(lines('1', '2', 'X', '4', '5', '6', '7', '8', '9', '10'), patch?.hunks ?? [])).toThrow(/does not apply/);
  });

  it('marks a missing final newline, and reads it back', () => {
    const diff = unifiedDiff('x', 'a', 'b');
    expect(diff).toBe('--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file\n');
    expect(applyHunks('a', parsePatch(diff)[0]?.hunks ?? [])).toBe('b');
    expect(unifiedDiff('new.txt', null, 'n\n')).toBe('--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1 @@\n+n\n');
  });

  it('compares file sets and summarises changes', () => {
    const one = { id: '1'.repeat(40), mode: '100644' as const };
    const two = { id: '2'.repeat(40), mode: '100644' as const };
    expect(
      diffFiles(
        new Map<string, FileVersion>([
          ['a', one],
          ['b', one],
          ['d', one],
        ]),
        new Map<string, FileVersion>([
          ['a', two],
          ['b', { ...one, mode: '100755' as const }],
          ['c', one],
        ]),
      ).map((change) => [change.path, change.status]),
    ).toEqual([
      ['a', 'modified'],
      ['b', 'mode changed'],
      ['c', 'added'],
      ['d', 'deleted'],
    ]);
    expect(
      formatStat([
        { path: 'a.txt', added: 3, deleted: 1 },
        { path: 'docs/b.md', added: 0, deleted: 2 },
      ]),
    ).toBe(' a.txt     | 4 +++-\n docs/b.md | 2 --\n 2 files changed, 3 insertions(+), 3 deletions(-)');
  });
});
