import { GitError } from '../errors.js';
import { splitLines } from '../util/text.js';
import type { Hunk } from '../diff/unified.js';

export interface FilePatch {
  readonly oldPath: string | null;
  readonly newPath: string | null;
  readonly hunks: readonly Hunk[];
}

/** Reads the unified diffs `unifiedDiff` writes (several files one after another). */
export function parsePatch(text: string): FilePatch[] {
  const lines = splitLines(text);
  const patches: FilePatch[] = [];
  let index = 0;
  const path = (line: string, marker: string) => {
    const value = line.slice(marker.length).replace(/\n$/, '');
    return value === '/dev/null' ? null : value.replace(/^[ab]\//, '');
  };
  while (index < lines.length) {
    const line = lines[index] as string;
    if (!line.startsWith('--- ')) {
      index += 1;
      continue;
    }
    const next = lines[index + 1];
    if (next === undefined || !next.startsWith('+++ ')) {
      throw new GitError('patch_failed', `line ${index + 2}: expected +++`);
    }
    const oldPath = path(line, '--- ');
    const newPath = path(next, '+++ ');
    index += 2;
    const hunks: Hunk[] = [];
    while (index < lines.length && (lines[index] as string).startsWith('@@ ')) {
      const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[index] as string);
      if (header === null) {
        throw new GitError('patch_failed', `line ${index + 1}: bad hunk header`);
      }
      const oldLines = header[2] === undefined ? 1 : Number(header[2]);
      const newLines = header[4] === undefined ? 1 : Number(header[4]);
      index += 1;
      const body: string[] = [];
      let seenOld = 0;
      let seenNew = 0;
      while (index < lines.length && (seenOld < oldLines || seenNew < newLines || (lines[index] as string).startsWith('\\'))) {
        const bodyLine = lines[index] as string;
        if (bodyLine.startsWith('\\')) {
          const last = body.length - 1;
          body[last] = (body[last] as string).replace(/\n$/, '');
        } else {
          body.push(bodyLine);
          if (bodyLine.startsWith(' ') || bodyLine.startsWith('-')) {
            seenOld += 1;
          }
          if (bodyLine.startsWith(' ') || bodyLine.startsWith('+')) {
            seenNew += 1;
          }
        }
        index += 1;
      }
      hunks.push({ oldStart: Number(header[1]), oldLines, newStart: Number(header[3]), newLines, lines: body });
    }
    patches.push({ oldPath, newPath, hunks });
  }
  return patches;
}

/**
 * Applies hunks to a text. Each hunk's context and removed lines must be found exactly, at the line the
 * hunk names or, failing that, at the nearest place after the previous hunk; otherwise the patch fails.
 */
export function applyHunks(text: string, hunks: readonly Hunk[]): string {
  const lines = splitLines(text);
  const out: string[] = [];
  let cursor = 0;
  // How far the previous hunk was found from where it said it would be.
  let offset = 0;
  for (const hunk of hunks) {
    const before = hunk.lines.filter((line) => !line.startsWith('+')).map((line) => line.slice(1));
    const after = hunk.lines.filter((line) => !line.startsWith('-')).map((line) => line.slice(1));
    const base = hunk.oldLines === 0 ? hunk.oldStart : hunk.oldStart - 1;
    const wanted = Math.max(cursor, base + offset);
    const fits = (at: number) => at >= cursor && at + before.length <= lines.length && before.every((line, offset) => lines[at + offset] === line);
    let at = -1;
    for (let distance = 0; distance <= lines.length; distance += 1) {
      if (fits(wanted + distance)) {
        at = wanted + distance;
        break;
      }
      if (distance > 0 && fits(wanted - distance)) {
        at = wanted - distance;
        break;
      }
    }
    if (at < 0) {
      throw new GitError('patch_failed', `a hunk at line ${hunk.oldStart} does not apply`);
    }
    out.push(...lines.slice(cursor, at), ...after);
    offset = at - base;
    cursor = at + before.length;
  }
  out.push(...lines.slice(cursor));
  return out.join('');
}
