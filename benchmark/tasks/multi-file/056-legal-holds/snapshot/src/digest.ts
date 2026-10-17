import { DAY, startOfDay } from './clock.js';
import { AuditError } from './errors.js';
import { CATEGORIES, type AuditRecord } from './events.js';

/** `2026-03-14: 4 records`, then a line per category with any, then the three busiest actors. */
export function dailyDigest(records: readonly AuditRecord[], day: string): string {
  const start = startOfDay(day);
  if (Number.isNaN(start)) {
    throw new AuditError('invalid_query', `'${day}' is not a day like 2026-03-14`);
  }
  const onDay = records.filter((record) => record.at >= start && record.at < start + DAY);
  const lines = [`${day}: ${String(onDay.length)} record${onDay.length === 1 ? '' : 's'}`];
  for (const category of CATEGORIES) {
    const count = onDay.filter((record) => record.category === category).length;
    if (count > 0) {
      lines.push(`  ${category} ${String(count)}`);
    }
  }
  const actors = new Map<string, number>();
  for (const record of onDay) {
    actors.set(record.actor, (actors.get(record.actor) ?? 0) + 1);
  }
  const busiest = [...actors].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1)).slice(0, 3);
  if (busiest.length > 0) {
    lines.push(`  busiest: ${busiest.map(([actor, count]) => `${actor} ${String(count)}`).join(', ')}`);
  }
  return lines.join('\n');
}
