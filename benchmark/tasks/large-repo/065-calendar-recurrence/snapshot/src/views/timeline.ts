import type { Calendar } from '../model/calendar.js';
import type { LocalDate } from '../time/civil.js';
import { addDays } from '../time/civil.js';
import { atTime } from '../time/local.js';
import { toInstant } from '../tz/convert.js';

/**
 * A day as text, one row per calendar, one character per `slotMinutes` from `startHour` to `endHour` on the
 * viewer's clock: `#` busy, `.` free. For terminals and emails.
 */
export function dayTimeline(calendars: readonly Calendar[], date: LocalDate, zone: string, startHour = 8, endHour = 18, slotMinutes = 30): string {
  const from = toInstant(atTime(date, startHour), zone);
  const to = endHour >= 24 ? toInstant(atTime(addDays(date, 1), 0), zone) : toInstant(atTime(date, endHour), zone);
  const slots = Math.round((to - from) / (slotMinutes * 60_000));
  const width = Math.max(...calendars.map((calendar) => calendar.name.length), 4);
  const header = `${''.padEnd(width)} ${Array.from({ length: slots }, (_, index) => ((startHour * 60 + index * slotMinutes) % 60 === 0 ? String(Math.floor((startHour * 60 + index * slotMinutes) / 60) % 10) : ' ')).join('')}`;
  const rows = calendars.map((calendar) => {
    const occurrences = calendar.occurrences(from, to).filter((occurrence) => calendar.get(occurrence.eventId).busy);
    const cells = Array.from({ length: slots }, (_, index) => {
      const slotStart = from + index * slotMinutes * 60_000;
      const slotEnd = slotStart + slotMinutes * 60_000;
      return occurrences.some((occurrence) => occurrence.start < slotEnd && occurrence.end > slotStart) ? '#' : '.';
    });
    return `${calendar.name.padEnd(width)} ${cells.join('')}`;
  });
  return [header, ...rows].join('\n');
}
