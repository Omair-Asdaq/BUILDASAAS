import { splitLines } from '../util/text.js';
import { diffSequences } from './myers.js';
import type { Change } from './tree-diff.js';

export interface FileStat {
  readonly path: string;
  readonly added: number;
  readonly deleted: number;
}

/** Lines added and deleted per change; `text` gives a side's content (empty for a side without the file). */
export function diffStat(changes: readonly Change[], text: (change: Change, side: 'old' | 'new') => string): FileStat[] {
  return changes.map((change) => {
    let added = 0;
    let deleted = 0;
    for (const op of diffSequences(splitLines(text(change, 'old')), splitLines(text(change, 'new')))) {
      if (op.kind === 'insert') {
        added += op.bEnd - op.bStart;
      } else if (op.kind === 'delete') {
        deleted += op.aEnd - op.aStart;
      }
    }
    return { path: change.path, added, deleted };
  });
}

/** ` path | 3 ++-` lines and a summary, bars scaled to `width` characters at most. */
export function formatStat(stats: readonly FileStat[], width = 40): string {
  if (stats.length === 0) {
    return '';
  }
  const nameWidth = Math.max(...stats.map((stat) => stat.path.length));
  const most = Math.max(...stats.map((stat) => stat.added + stat.deleted));
  const scale = most > width ? width / most : 1;
  const countWidth = String(most).length;
  const lines = stats.map((stat) => {
    const plus = Math.round(stat.added * scale);
    const minus = Math.round(stat.deleted * scale);
    return ` ${stat.path.padEnd(nameWidth)} | ${String(stat.added + stat.deleted).padStart(countWidth)} ${'+'.repeat(plus)}${'-'.repeat(minus)}`.trimEnd();
  });
  const added = stats.reduce((sum, stat) => sum + stat.added, 0);
  const deleted = stats.reduce((sum, stat) => sum + stat.deleted, 0);
  const files = `${stats.length} file${stats.length === 1 ? '' : 's'} changed`;
  const parts = [files, ...(added > 0 ? [`${added} insertion${added === 1 ? '' : 's'}(+)`] : []), ...(deleted > 0 ? [`${deleted} deletion${deleted === 1 ? '' : 's'}(-)`] : [])];
  return `${lines.join('\n')}\n ${parts.join(', ')}`;
}
