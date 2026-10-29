import { ManualClock } from '../clock.js';
import { Calendar } from '../model/calendar.js';
import { localDateTime } from '../time/local.js';
import type { LocalDateTime } from '../time/local.js';
import { formatInstant, toInstant } from '../tz/convert.js';

/** A calendar on a manual clock set to a local time in its zone. */
export function testCalendar(zone = 'UTC', now: LocalDateTime = localDateTime(2024, 1, 1)): { calendar: Calendar; clock: ManualClock } {
  const clock = new ManualClock(toInstant(now, zone));
  return { calendar: new Calendar('cal-1', 'Test', zone, clock), clock };
}

/** An instant from a local time written as text: `at('2024-03-10T09:00', 'America/New_York')`. */
export function at(text: string, zone = 'UTC'): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(text);
  if (match === null) {
    throw new Error(`bad test time ${text}`);
  }
  return toInstant(localDateTime(Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4]), Number(match[5])), zone);
}

/** Occurrence starts shown on a zone's clock, for readable assertions. */
export function startsIn(occurrences: readonly { start: number }[], zone: string): string[] {
  return occurrences.map((occurrence) => formatInstant(occurrence.start, zone));
}
