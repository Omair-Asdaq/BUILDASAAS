import type { Calendar } from '../model/calendar.js';
import { parseDate } from '../time/civil.js';
import { atTime } from '../time/local.js';
import { holidays } from './holidays.js';

/** Adds a region's holidays for a year as all-day events, skipping any already there (same title and day). */
export function addHolidays(calendar: Calendar, region: string, year: number): number {
  const existing = new Set(calendar.events().map((event) => `${event.title}|${event.start.year}-${event.start.month}-${event.start.day}`));
  let added = 0;
  for (const holiday of holidays(region, year)) {
    const date = parseDate(holiday.date);
    if (existing.has(`${holiday.name}|${date.year}-${date.month}-${date.day}`)) {
      continue;
    }
    calendar.add({ title: holiday.name, start: atTime(date, 0), allDay: true, durationMinutes: 1440, busy: false, zone: calendar.defaultZone });
    added += 1;
  }
  return added;
}
