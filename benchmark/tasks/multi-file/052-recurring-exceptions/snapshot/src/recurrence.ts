import { BookingError } from './errors.js';
import { DAY, WEEK, formatTime, icsTime, startOfDay, weekdayOf } from './time.js';

export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface Rule {
  readonly freq: 'daily' | 'weekly';
  /** Every `interval` days or weeks; 1 when absent. */
  readonly interval?: number;
  /** Weekly only: the weekdays, 1 Monday … 7 Sunday; the start's weekday when absent. */
  readonly byWeekday?: readonly Weekday[];
  /** How many occurrences in all. */
  readonly count?: number;
  /** No occurrence starts after this time. */
  readonly until?: number;
}

/** The most occurrences a series may have. */
export const MAX_OCCURRENCES = 500;

const DAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function invalid(why: string): BookingError {
  return new BookingError('invalid_rule', why);
}

export function validateRule(rule: Rule, start: number): void {
  const interval = rule.interval ?? 1;
  if (!Number.isSafeInteger(interval) || interval < 1) {
    throw invalid('an interval is a whole number of at least 1');
  }
  if (rule.byWeekday !== undefined) {
    if (rule.freq !== 'weekly') {
      throw invalid('only a weekly rule has weekdays');
    }
    if (rule.byWeekday.length === 0 || rule.byWeekday.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) {
      throw invalid('weekdays are 1 (Monday) to 7 (Sunday)');
    }
  }
  if ((rule.count === undefined) === (rule.until === undefined)) {
    throw invalid('a rule ends after a count or at an until: exactly one of the two');
  }
  if (rule.count !== undefined && (!Number.isSafeInteger(rule.count) || rule.count < 1 || rule.count > MAX_OCCURRENCES)) {
    throw invalid(`a count is a whole number from 1 to ${String(MAX_OCCURRENCES)}`);
  }
  if (rule.until !== undefined && rule.until < start) {
    throw invalid('until is before the start');
  }
}

function sortedDays(days: readonly Weekday[]): Weekday[] {
  return [...new Set(days)].sort((a, b) => a - b);
}

/** A series' occurrence starts, from its start and in order, that start before `before`. */
export function expand(start: number, rule: Rule | undefined, before: number): number[] {
  if (rule === undefined) {
    return start < before ? [start] : [];
  }
  const starts: number[] = [];
  const interval = rule.interval ?? 1;
  const limit = rule.count ?? MAX_OCCURRENCES;
  const last = rule.until ?? Number.POSITIVE_INFINITY;
  if (rule.freq === 'daily') {
    for (let time = start; starts.length < limit && time <= last && time < before; time += interval * DAY) {
      starts.push(time);
    }
    return starts;
  }
  const days = sortedDays(rule.byWeekday ?? [weekdayOf(start) as Weekday]);
  const timeOfDay = start - startOfDay(start);
  const monday = startOfDay(start) - (weekdayOf(start) - 1) * DAY;
  for (let week = monday; ; week += interval * WEEK) {
    for (const day of days) {
      const candidate = week + (day - 1) * DAY + timeOfDay;
      if (candidate < start) {
        continue;
      }
      if (starts.length >= limit || candidate > last || candidate >= before) {
        return starts;
      }
      starts.push(candidate);
    }
  }
}

/** `weekly on Mon, Wed, 6 times`, or `every 2 days, until 2026-04-01T09:00`. */
export function describeRule(rule: Rule): string {
  const interval = rule.interval ?? 1;
  let text =
    interval === 1 ? rule.freq : `every ${String(interval)} ${rule.freq === 'daily' ? 'days' : 'weeks'}`;
  if (rule.byWeekday !== undefined) {
    text += ` on ${sortedDays(rule.byWeekday)
      .map((day) => DAY_NAMES[day - 1])
      .join(', ')}`;
  }
  return rule.count !== undefined
    ? `${text}, ${String(rule.count)} times`
    : `${text}, until ${formatTime(rule.until ?? 0)}`;
}

/** `FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE;COUNT=6`, for iCalendar. */
export function rrule(rule: Rule): string {
  const parts = [`FREQ=${rule.freq.toUpperCase()}`, `INTERVAL=${String(rule.interval ?? 1)}`];
  if (rule.byWeekday !== undefined) {
    parts.push(`BYDAY=${sortedDays(rule.byWeekday)
      .map((day) => DAY_CODES[day - 1])
      .join(',')}`);
  }
  if (rule.count !== undefined) {
    parts.push(`COUNT=${String(rule.count)}`);
  }
  if (rule.until !== undefined) {
    parts.push(`UNTIL=${icsTime(rule.until)}`);
  }
  return parts.join(';');
}
