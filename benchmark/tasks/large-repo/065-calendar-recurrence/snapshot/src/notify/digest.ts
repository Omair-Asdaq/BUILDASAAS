import type { Calendar } from '../model/calendar.js';
import { DAY_MS } from '../time/civil.js';
import { atTime, dateOf } from '../time/local.js';
import { toInstant, toLocal } from '../tz/convert.js';
import { agendaDays } from '../views/agenda.js';
import { conflicts } from '../schedule/conflicts.js';

/** The morning email: today's agenda on the reader's wall clock, and any clashes. */
export function dailyDigest(calendars: readonly Calendar[], now: number, zone: string): string {
  const today = dateOf(toLocal(now, zone));
  const from = toInstant(atTime(today, 0), zone);
  const to = toInstant(atTime(dateOf(toLocal(from + DAY_MS + 3_600_000, zone)), 0), zone);
  const days = agendaDays(calendars, from, to, zone);
  const lines = [`Your day, ${days[0]?.date ?? `${today.year}-${String(today.month).padStart(2, '0')}-${String(today.day).padStart(2, '0')}`}`];
  const items = days.flatMap((day) => day.items);
  if (items.length === 0) {
    lines.push('Nothing scheduled.');
  } else {
    lines.push(...items.map((item) => `- ${item.time} ${item.title}`));
  }
  const clashes = conflicts(calendars, from, to);
  if (clashes.length > 0) {
    lines.push('', 'Clashes:', ...clashes.map((clash) => `- ${clash.first.title} / ${clash.second.title} (${clash.overlapMinutes} min)`));
  }
  return lines.join('\n');
}
