/** Lines of unchanged context kept around a file's changed region. */
const DIFF_CONTEXT_LINES = 3;
/** The most diff lines shown for one file, so one large file cannot crowd out the rest. */
const DIFF_MAX_LINES_PER_FILE = 300;
/** The most characters of one diff line; a minified bundle is one enormous line. */
const DIFF_MAX_LINE_CHARS = 400;
/** The bound on the whole diff, so the reviewer prompt stays inside the context and the budget. */
const DIFF_MAX_TOTAL_CHARS = 60_000;

function clip(line: string): string {
  return line.length > DIFF_MAX_LINE_CHARS
    ? `${line.slice(0, DIFF_MAX_LINE_CHARS)}… (${String(line.length - DIFF_MAX_LINE_CHARS)} chars cut)`
    : line;
}

function boundedLines(lines: string[]): string[] {
  if (lines.length <= DIFF_MAX_LINES_PER_FILE) {
    return lines;
  }
  return [
    ...lines.slice(0, DIFF_MAX_LINES_PER_FILE),
    `… ${String(lines.length - DIFF_MAX_LINES_PER_FILE)} more diff lines truncated`,
  ];
}

/**
 * One hunk spanning the changed region of a file: the common prefix and suffix are trimmed, so an
 * edit deep in a long file is shown (with its context) rather than cut off behind an unchanged head.
 */
function changedHunk(before: string, after: string): string[] {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start += 1;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const from = Math.max(0, start - DIFF_CONTEXT_LINES);
  const lines = [`@@ line ${String(start + 1)} @@`];
  lines.push(...a.slice(from, start).map((line) => ` ${clip(line)}`));
  lines.push(...a.slice(start, endA).map((line) => `-${clip(line)}`));
  lines.push(...b.slice(start, endB).map((line) => `+${clip(line)}`));
  lines.push(...a.slice(endA, endA + DIFF_CONTEXT_LINES).map((line) => ` ${clip(line)}`));
  return lines;
}

/**
 * A unified-enough diff: added/removed/changed, from the baseline to the current workspace. Each
 * entry carries the changed lines (bounded per line, per file and in total) — the reviewer judges
 * code, and a list of changed names alone gives it nothing to find a defect in.
 */
export function diffAgainst(
  baseline: ReadonlyMap<string, string>,
  current: ReadonlyMap<string, string>,
): string {
  const paths = [...new Set([...baseline.keys(), ...current.keys()])].sort();
  const lines: string[] = [];
  for (const path of paths) {
    const before = baseline.get(path);
    const after = current.get(path);
    if (before === after) {
      continue;
    }
    if (before === undefined) {
      const added = (after ?? '').split('\n');
      lines.push(`+++ ${path} (added, ${String(added.length)} lines)`);
      lines.push(...boundedLines(added.map((line) => `+${clip(line)}`)));
    } else if (after === undefined) {
      lines.push(`--- ${path} (removed)`);
    } else {
      lines.push(`~ ${path} (changed)`);
      lines.push(...boundedLines(changedHunk(before, after)));
    }
  }
  const diff = lines.join('\n');
  return diff.length > DIFF_MAX_TOTAL_CHARS
    ? `${diff.slice(0, DIFF_MAX_TOTAL_CHARS)}\n… diff truncated at ${String(DIFF_MAX_TOTAL_CHARS)} characters`
    : diff;
}
