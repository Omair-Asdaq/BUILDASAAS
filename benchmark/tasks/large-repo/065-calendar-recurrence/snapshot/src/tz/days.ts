import { addDays } from '../time/civil.js';
import type { LocalDate } from '../time/civil.js';
import { atTime } from '../time/local.js';
import { toInstant } from './convert.js';

/** The instants a local day runs between in a zone: midnight to the next midnight. */
export function dayRange(date: LocalDate, zone: string): { start: number; end: number } {
  return { start: toInstant(atTime(date, 0), zone), end: toInstant(atTime(addDays(date, 1), 0), zone) };
}

/** How long a local day is in a zone: 24 hours, or 23 and 25 on DST change days. */
export function hoursInDay(date: LocalDate, zone: string): number {
  const range = dayRange(date, zone);
  return (range.end - range.start) / 3_600_000;
}

/** The local days of a span of days that are not 24 hours long. */
export function unusualDays(first: LocalDate, days: number, zone: string): { date: LocalDate; hours: number }[] {
  const out: { date: LocalDate; hours: number }[] = [];
  for (let index = 0; index < days; index += 1) {
    const date = addDays(first, index);
    const hours = hoursInDay(date, zone);
    if (hours !== 24) {
      out.push({ date, hours });
    }
  }
  return out;
}
