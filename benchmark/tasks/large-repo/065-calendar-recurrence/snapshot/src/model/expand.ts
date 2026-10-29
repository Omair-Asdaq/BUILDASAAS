import { DAY_MS, MINUTE_MS, dayOfWeek } from '../time/civil.js';
import { dateOf } from '../time/local.js';
import { toInstant, toLocal } from '../tz/convert.js';
import type { CalendarEvent } from './event.js';

/** The most occurrences one expansion looks at: a guard against a rule that never ends. */
export const MAX_STEPS = 100_000;

/**
 * The start instants of an event's occurrences that overlap `[from, to)`. The first occurrence is the
 * event's start; a rule then steps by a day (or for a weekly rule with days, a day at a time inside every
 * `interval`-th week) of elapsed time.
 */
export function occurrenceStarts(event: CalendarEvent, from: number, to: number): number[] {
  const first = toInstant(event.start, event.zone);
  const length = event.durationMinutes * MINUTE_MS;
  const rule = event.recurrence;
  if (rule === null) {
    return first < to && first + length > from ? [first] : [];
  }
  const out: number[] = [];
  let produced = 0;
  const take = (start: number): boolean => {
    if (rule.until !== null && start > rule.until) {
      return false;
    }
    produced += 1;
    if (start < to && start + length > from) {
      out.push(start);
    }
    return rule.count === null || produced < rule.count;
  };
  if (rule.freq === 'DAILY') {
    for (let step = 0; step < MAX_STEPS; step += 1) {
      const start = first + step * rule.interval * DAY_MS;
      if (start >= to || !take(start)) {
        break;
      }
    }
    return out;
  }
  const days = rule.byDay.length === 0 ? [dayOfWeek(dateOf(event.start))] : rule.byDay;
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const start = first + step * DAY_MS;
    if (start >= to) {
      break;
    }
    const week = Math.floor(step / 7);
    if (week % rule.interval !== 0 || !days.includes(dayOfWeek(dateOf(toLocal(start, event.zone))))) {
      continue;
    }
    if (!take(start)) {
      break;
    }
  }
  return out;
}
