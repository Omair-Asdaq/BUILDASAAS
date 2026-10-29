import { diffSequences } from '../diff/myers.js';
import { splitLines } from '../util/text.js';

export type ConflictStyle = 'merge' | 'diff3';

export interface MergeLabels {
  readonly ours: string;
  readonly base: string;
  readonly theirs: string;
}

export interface LineMerge {
  readonly text: string;
  readonly conflicts: number;
}

/** One side's change to the base: base lines [start, end) replaced by `lines`. */
interface Edit {
  readonly start: number;
  end: number;
  readonly lines: string[];
}

/** A side's changes to the base, each run of deleted and inserted lines as one edit. */
function edits(base: readonly string[], side: readonly string[]): Edit[] {
  const out: Edit[] = [];
  let joined = false;
  for (const op of diffSequences(base, side)) {
    if (op.kind === 'equal') {
      joined = false;
      continue;
    }
    const lines = op.kind === 'insert' ? side.slice(op.bStart, op.bEnd) : [];
    const last = out[out.length - 1];
    if (joined && last !== undefined) {
      last.end = op.aEnd;
      last.lines.push(...lines);
    } else {
      out.push({ start: op.aStart, end: op.aEnd, lines: [...lines] });
    }
    joined = true;
  }
  return out;
}

/** The base region [start, end) with a side's edits in it applied. */
function replay(base: readonly string[], start: number, end: number, changes: readonly Edit[]): string[] {
  const out: string[] = [];
  let position = start;
  for (const change of changes) {
    out.push(...base.slice(position, change.start), ...change.lines);
    position = change.end;
  }
  out.push(...base.slice(position, end));
  return out;
}

function same(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((line, index) => line === b[index]);
}

function terminated(lines: readonly string[]): string[] {
  return lines.map((line) => (line.endsWith('\n') ? line : `${line}\n`));
}

/**
 * A three-way merge of texts by lines. Changes from the two sides that overlap or touch (no unchanged base
 * line between them) form one region; a region only one side changed takes that side, a region both changed
 * identically takes it once, and anything else is a conflict written between markers.
 */
export function mergeLines(base: string, ours: string, theirs: string, labels: MergeLabels, style: ConflictStyle = 'merge'): LineMerge {
  const b = splitLines(base);
  const mine = edits(b, splitLines(ours));
  const yours = edits(b, splitLines(theirs));
  const out: string[] = [];
  let conflicts = 0;
  let position = 0;
  let i = 0;
  let j = 0;
  while (i < mine.length || j < yours.length) {
    const takeMine = j >= yours.length || (i < mine.length && (mine[i] as Edit).start <= (yours[j] as Edit).start);
    const first = (takeMine ? mine[i++] : yours[j++]) as Edit;
    const ourEdits = takeMine ? [first] : [];
    const theirEdits = takeMine ? [] : [first];
    const start = first.start;
    let end = first.end;
    for (let grew = true; grew; ) {
      grew = false;
      while (i < mine.length && (mine[i] as Edit).start <= end) {
        const edit = mine[i++] as Edit;
        ourEdits.push(edit);
        end = Math.max(end, edit.end);
        grew = true;
      }
      while (j < yours.length && (yours[j] as Edit).start <= end) {
        const edit = yours[j++] as Edit;
        theirEdits.push(edit);
        end = Math.max(end, edit.end);
        grew = true;
      }
    }
    out.push(...b.slice(position, start));
    position = end;
    const oursText = replay(b, start, end, ourEdits);
    const theirsText = replay(b, start, end, theirEdits);
    if (theirEdits.length === 0 || same(oursText, theirsText)) {
      out.push(...oursText);
      continue;
    }
    if (ourEdits.length === 0) {
      out.push(...theirsText);
      continue;
    }
    conflicts += 1;
    if (style === 'diff3') {
      out.push(`<<<<<<< ${labels.ours}\n`, ...terminated(oursText), `||||||| ${labels.base}\n`, ...terminated(b.slice(start, end)), '=======\n', ...terminated(theirsText), `>>>>>>> ${labels.theirs}\n`);
      continue;
    }
    let prefix = 0;
    while (prefix < oursText.length && prefix < theirsText.length && oursText[prefix] === theirsText[prefix]) {
      prefix += 1;
    }
    let suffix = 0;
    while (
      suffix < oursText.length - prefix &&
      suffix < theirsText.length - prefix &&
      oursText[oursText.length - 1 - suffix] === theirsText[theirsText.length - 1 - suffix]
    ) {
      suffix += 1;
    }
    out.push(
      ...oursText.slice(0, prefix),
      `<<<<<<< ${labels.ours}\n`,
      ...terminated(oursText.slice(prefix, oursText.length - suffix)),
      '=======\n',
      ...terminated(theirsText.slice(prefix, theirsText.length - suffix)),
      `>>>>>>> ${labels.theirs}\n`,
      ...oursText.slice(oursText.length - suffix),
    );
  }
  out.push(...b.slice(position));
  return { text: out.join(''), conflicts };
}
