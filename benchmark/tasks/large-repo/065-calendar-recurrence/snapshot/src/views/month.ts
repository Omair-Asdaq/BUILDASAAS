import type { Calendar } from '../model/calendar.js';
import { addDays, daysInMonth, formatDate, startOfWeek } from '../time/civil.js';
import type { LocalDate } from '../time/civil.js';
import { atTime, dateOf } from '../time/local.js';
import { toInstant, toLocal } from '../tz/convert.js';

export interface MonthCell {
  readonly date: string;
  readonly inMonth: boolean;
  readonly titles: readonly string[];
}

/** A month as weeks of seven days (Monday first), each day with the titles of what happens on it. */
export function monthGrid(calendars: readonly Calendar[], year: number, month: number, zone: string): MonthCell[][] {
  const first: LocalDate = { year, month, day: 1 };
  const last: LocalDate = { year, month, day: daysInMonth(year, month) };
  const gridStart = startOfWeek(first);
  const from = toInstant(atTime(gridStart, 0), zone);
  const to = toInstant(atTime(addDays(startOfWeek(last), 7), 0), zone);
  const byDay = new Map<string, string[]>();
  for (const calendar of calendars) {
    for (const occurrence of calendar.occurrences(from, to)) {
      let day = dateOf(toLocal(Math.max(occurrence.start, from), zone));
      const lastDay = dateOf(toLocal(Math.min(occurrence.end, to) - 1, zone));
      for (;;) {
        const key = formatDate(day);
        byDay.set(key, [...(byDay.get(key) ?? []), occurrence.title]);
        if (key === formatDate(lastDay)) {
          break;
        }
        day = addDays(day, 1);
      }
    }
  }
  const weeks: MonthCell[][] = [];
  let day = gridStart;
  while (weeks.length === 0 || day.month === month) {
    const week: MonthCell[] = [];
    for (let index = 0; index < 7; index += 1) {
      const key = formatDate(day);
      week.push({ date: key, inMonth: day.month === month, titles: byDay.get(key) ?? [] });
      day = addDays(day, 1);
    }
    weeks.push(week);
  }
  return weeks;
}
