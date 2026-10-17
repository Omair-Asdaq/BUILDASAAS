import { splitLines } from '../util/text.js';
import { diffSequences } from './myers.js';
import type { DiffOp } from './myers.js';

export interface Hunk {
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  /** Lines with their first character ` `, `-` or `+` and their newline (if they have one). */
  readonly lines: readonly string[];
}

const NO_NEWLINE = '\\ No newline at end of file\n';

/** The hunks that turn one text into another, `context` unchanged lines around each change. */
export function diffHunks(oldText: string, newText: string, context = 3): Hunk[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const ops = diffSequences(a, b);
  const changes = ops.filter((op) => op.kind !== 'equal');
  if (changes.length === 0) {
    return [];
  }
  // Changes closer than twice the context share a hunk.
  const groups: DiffOp[][] = [[changes[0] as DiffOp]];
  for (let index = 1; index < changes.length; index += 1) {
    const change = changes[index] as DiffOp;
    const group = groups[groups.length - 1] as DiffOp[];
    if (change.aStart - (group[group.length - 1] as DiffOp).aEnd > 2 * context) {
      groups.push([change]);
    } else {
      group.push(change);
    }
  }
  return groups.map((group) => {
      const firstChange = group[0] as DiffOp;
      const lastChange = group[group.length - 1] as DiffOp;
      const aStart = Math.max(0, firstChange.aStart - context);
      const bStart = Math.max(0, firstChange.bStart - context);
      const aEnd = Math.min(a.length, lastChange.aEnd + context);
      const bEnd = Math.min(b.length, lastChange.bEnd + context);
      const lines: string[] = [];
      for (const op of ops) {
        if (op.kind === 'equal') {
          for (let index = Math.max(op.aStart, aStart); index < Math.min(op.aEnd, aEnd); index += 1) {
            lines.push(` ${a[index]}`);
          }
        } else if (op.kind === 'delete' && op.aStart >= aStart && op.aEnd <= aEnd) {
          for (let index = op.aStart; index < op.aEnd; index += 1) {
            lines.push(`-${a[index]}`);
          }
        } else if (op.kind === 'insert' && op.bStart >= bStart && op.bEnd <= bEnd) {
          for (let index = op.bStart; index < op.bEnd; index += 1) {
            lines.push(`+${b[index]}`);
          }
        }
      }
      return { oldStart: aEnd - aStart === 0 ? aStart : aStart + 1, oldLines: aEnd - aStart, newStart: bEnd - bStart === 0 ? bStart : bStart + 1, newLines: bEnd - bStart, lines };
    });
}

function range(start: number, count: number): string {
  return count === 1 ? `${start}` : `${start},${count}`;
}

export function formatHunk(hunk: Hunk): string {
  const body = hunk.lines.map((line) => (line.endsWith('\n') ? line : `${line}\n${NO_NEWLINE}`)).join('');
  return `@@ -${range(hunk.oldStart, hunk.oldLines)} +${range(hunk.newStart, hunk.newLines)} @@\n${body}`;
}

/** A unified diff of one file; `null` for a side where the file does not exist. */
export function unifiedDiff(path: string, oldText: string | null, newText: string | null, context = 3): string {
  const hunks = diffHunks(oldText ?? '', newText ?? '', context);
  if (hunks.length === 0) {
    return '';
  }
  const header = `--- ${oldText === null ? '/dev/null' : `a/${path}`}\n+++ ${newText === null ? '/dev/null' : `b/${path}`}\n`;
  return header + hunks.map(formatHunk).join('');
}
