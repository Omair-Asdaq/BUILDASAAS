import type { Calendar } from '../model/calendar.js';
import { addDays, formatDate, startOfWeek } from '../time/civil.js';
import { dateOf } from '../time/local.js';
import { toLocal } from '../tz/convert.js';

export interface WeekTotal {
  /** The week's first day (Monday), on the report's wall clock. */
  readonly week: string;
  readonly minutes: number;
  readonly byTag: Readonly<Record<string, number>>;
}

/** A tag is a word starting with `#` in the title: "Design review #design". Untagged time counts as `other`. */
export function tagsOf(title: string): string[] {
  const tags = title.match(/#[A-Za-z0-9_-]+/g)?.map((tag) => tag.slice(1).toLowerCase()) ?? [];
  return tags.length === 0 ? ['other'] : [...new Set(tags)];
}

/** Time spent in busy, timed occurrences of `[from, to)`, week by week, by tag. */
export function weeklyTime(calendars: readonly Calendar[], from: number, to: number, zone: string): WeekTotal[] {
  const weeks = new Map<string, { minutes: number; byTag: Record<string, number> }>();
  for (const calendar of calendars) {
    for (const occurrence of calendar.occurrences(from, to)) {
      if (occurrence.allDay || !calendar.get(occurrence.eventId).busy) {
        continue;
      }
      const minutes = Math.round((Math.min(occurrence.end, to) - Math.max(occurrence.start, from)) / 60_000);
      const week = formatDate(startOfWeek(dateOf(toLocal(occurrence.start, zone))));
      const entry = weeks.get(week) ?? { minutes: 0, byTag: {} };
      entry.minutes += minutes;
      for (const tag of tagsOf(occurrence.title)) {
        entry.byTag[tag] = (entry.byTag[tag] ?? 0) + minutes;
      }
      weeks.set(week, entry);
    }
  }
  return [...weeks.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([week, entry]) => ({ week, ...entry }));
}

/** The days of the week starting `monday`, for report headings. */
export function weekDays(monday: string): string[] {
  const [year, month, day] = monday.split('-').map(Number);
  return Array.from({ length: 7 }, (_, index) => formatDate(addDays({ year: year ?? 0, month: month ?? 0, day: day ?? 0 }, index)));
}
