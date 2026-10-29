import type { Calendar } from '../model/calendar.js';
import { addDays, formatDate } from '../time/civil.js';
import type { LocalDate } from '../time/civil.js';
import { atTime, dateOf, minuteOfDay } from '../time/local.js';
import { toInstant, toLocal } from '../tz/convert.js';

export interface WeekBlock {
  readonly title: string;
  readonly eventId: string;
  /** Minutes after midnight on the day's wall clock. */
  readonly top: number;
  readonly height: number;
}

export interface WeekColumn {
  readonly date: string;
  readonly allDay: readonly string[];
  readonly blocks: readonly WeekBlock[];
}

/** Seven columns from `monday`: all-day titles above, timed blocks placed by minute on the viewer's clock. */
export function weekColumns(calendars: readonly Calendar[], monday: LocalDate, zone: string): WeekColumn[] {
  const columns: WeekColumn[] = [];
  for (let index = 0; index < 7; index += 1) {
    const date = addDays(monday, index);
    const from = toInstant(atTime(date, 0), zone);
    const to = toInstant(atTime(addDays(date, 1), 0), zone);
    const allDay: string[] = [];
    const blocks: WeekBlock[] = [];
    for (const calendar of calendars) {
      for (const occurrence of calendar.occurrences(from, to)) {
        if (occurrence.allDay) {
          allDay.push(occurrence.title);
          continue;
        }
        const start = Math.max(occurrence.start, from);
        const end = Math.min(occurrence.end, to);
        const local = toLocal(start, zone);
        const top = formatDate(dateOf(local)) === formatDate(date) ? minuteOfDay(local) : 0;
        blocks.push({ title: occurrence.title, eventId: occurrence.eventId, top, height: Math.round((end - start) / 60_000) });
      }
    }
    columns.push({ date: formatDate(date), allDay, blocks: blocks.sort((a, b) => a.top - b.top || b.height - a.height) });
  }
  return columns;
}
