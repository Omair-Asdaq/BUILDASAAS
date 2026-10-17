import type { BusinessCalendar } from './calendar.js';
import { DAY, MINUTE, startOfUtcDay } from './clock.js';
import { SlaError } from './errors.js';

/** Working minutes between two times; 0 when `to` is not after `from`. */
export function businessMinutesBetween(calendar: BusinessCalendar, from: number, to: number): number {
  let total = 0;
  for (let day = startOfUtcDay(from); day < to; day += DAY) {
    const window = calendar.window(day);
    if (window !== null) {
      total += Math.max(0, Math.min(window.end, to) - Math.max(window.start, from));
    }
  }
  return total / MINUTE;
}

/** The moment `minutes` working minutes after `from`. */
export function addBusinessMinutes(calendar: BusinessCalendar, from: number, minutes: number): number {
  let remaining = minutes * MINUTE;
  for (let day = startOfUtcDay(from), guard = 0; guard < 3660; day += DAY, guard += 1) {
    const window = calendar.window(day);
    if (window === null) {
      continue;
    }
    const start = Math.max(window.start, from);
    if (start >= window.end) {
      continue;
    }
    if (start + remaining <= window.end) {
      return start + remaining;
    }
    remaining -= window.end - start;
  }
  throw new SlaError('invalid_calendar', 'the calendar has no working time in the next ten years');
}
