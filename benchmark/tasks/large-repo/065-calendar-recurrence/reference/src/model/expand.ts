import {
  DAY_MS,
  addDays,
  compareDates,
  dayOfWeek,
  daysFromCivil,
  civilFromDays,
  daysInMonth,
  daysInYear,
  nthWeekdayOfMonth,
  startOfWeek,
} from '../time/civil.js';
import type { LocalDate } from '../time/civil.js';
import { atTime, dateOf, formatLocal, sameLocal } from '../time/local.js';
import type { LocalDateTime } from '../time/local.js';
import { toInstant, toLocal } from '../tz/convert.js';
import type { CalendarEvent } from './event.js';
import type { RecurrenceRule, WeekdayNum } from './recurrence.js';

/** The most periods (days, weeks, months, years) one expansion walks: a guard against rules that never match. */
export const MAX_PERIODS = 100_000;

function unique(dates: LocalDate[]): LocalDate[] {
  const sorted = [...dates].sort(compareDates);
  return sorted.filter((date, index) => index === 0 || compareDates(date, sorted[index - 1] as LocalDate) !== 0);
}

/** The days of a month a BYMONTHDAY list names; negative days count from the end, and days the month lacks are dropped. */
function monthDays(year: number, month: number, byMonthDay: readonly number[]): number[] {
  const length = daysInMonth(year, month);
  return byMonthDay.map((day) => (day > 0 ? day : length + day + 1)).filter((day) => day >= 1 && day <= length);
}

/** The days of a month a BYDAY list names: an ordinal picks one such weekday, no ordinal every one. */
function monthWeekdays(year: number, month: number, byDay: readonly WeekdayNum[]): number[] {
  const out: number[] = [];
  for (const day of byDay) {
    if (day.ordinal === null) {
      for (let n = 1; n <= 5; n += 1) {
        const date = nthWeekdayOfMonth(year, month, day.weekday, n);
        if (date !== null) {
          out.push(date.day);
        }
      }
    } else {
      const date = nthWeekdayOfMonth(year, month, day.weekday, day.ordinal);
      if (date !== null) {
        out.push(date.day);
      }
    }
  }
  return out;
}

/** The days of a year a BYDAY list names, an ordinal counting within the whole year. */
function yearWeekdays(year: number, byDay: readonly WeekdayNum[]): LocalDate[] {
  const first = daysFromCivil(year, 1, 1);
  const length = daysInYear(year);
  const out: LocalDate[] = [];
  for (const day of byDay) {
    const offset = (day.weekday - dayOfWeek({ year, month: 1, day: 1 }) + 7) % 7;
    const all: number[] = [];
    for (let index = offset; index < length; index += 7) {
      all.push(first + index);
    }
    const picked = day.ordinal === null ? all : [day.ordinal > 0 ? all[day.ordinal - 1] : all[all.length + day.ordinal]].filter((value): value is number => value !== undefined);
    out.push(...picked.map(civilFromDays));
  }
  return out;
}

/** The days of one month the rule's BYMONTHDAY and BYDAY choose (both must match when both are set). */
function daysOfMonth(rule: RecurrenceRule, year: number, month: number, startDay: number): LocalDate[] {
  const hasMonthDay = rule.byMonthDay.length > 0;
  const hasDay = rule.byDay.length > 0;
  let days: number[];
  if (hasMonthDay && hasDay) {
    const weekdays = new Set(monthWeekdays(year, month, rule.byDay));
    days = monthDays(year, month, rule.byMonthDay).filter((day) => weekdays.has(day));
  } else if (hasMonthDay) {
    days = monthDays(year, month, rule.byMonthDay);
  } else if (hasDay) {
    days = monthWeekdays(year, month, rule.byDay);
  } else {
    days = startDay <= daysInMonth(year, month) ? [startDay] : [];
  }
  return days.map((day) => ({ year, month, day }));
}

function passesDayFilters(rule: RecurrenceRule, date: LocalDate): boolean {
  if (rule.byMonth.length > 0 && !rule.byMonth.includes(date.month)) {
    return false;
  }
  if (rule.byMonthDay.length > 0 && !monthDays(date.year, date.month, rule.byMonthDay).includes(date.day)) {
    return false;
  }
  return rule.byDay.length === 0 || rule.byDay.some((day) => day.weekday === dayOfWeek(date));
}

/** BYSETPOS: the n-th (or n-th from last) of the period's days. */
function setPositions(rule: RecurrenceRule, dates: LocalDate[]): LocalDate[] {
  if (rule.bySetPos.length === 0) {
    return dates;
  }
  return unique(rule.bySetPos.map((position) => dates[position > 0 ? position - 1 : dates.length + position]).filter((date): date is LocalDate => date !== undefined));
}

/** The days of period `index` (0 holds the start), and the period's first day. */
function period(rule: RecurrenceRule, index: number, start: LocalDate): { first: LocalDate; dates: LocalDate[] } {
  switch (rule.freq) {
    case 'DAILY': {
      const date = addDays(start, index * rule.interval);
      return { first: date, dates: passesDayFilters(rule, date) ? [date] : [] };
    }
    case 'WEEKLY': {
      const first = addDays(startOfWeek(start, rule.wkst), index * 7 * rule.interval);
      const weekdays = rule.byDay.length === 0 ? [dayOfWeek(start)] : rule.byDay.map((day) => day.weekday);
      const dates = Array.from({ length: 7 }, (_, offset) => addDays(first, offset)).filter(
        (date) => weekdays.includes(dayOfWeek(date)) && (rule.byMonth.length === 0 || rule.byMonth.includes(date.month)),
      );
      return { first, dates: setPositions(rule, unique(dates)) };
    }
    case 'MONTHLY': {
      const monthIndex = start.year * 12 + (start.month - 1) + index * rule.interval;
      const year = Math.floor(monthIndex / 12);
      const month = (monthIndex % 12) + 1;
      const first = { year, month, day: 1 };
      if (rule.byMonth.length > 0 && !rule.byMonth.includes(month)) {
        return { first, dates: [] };
      }
      return { first, dates: setPositions(rule, unique(daysOfMonth(rule, year, month, start.day))) };
    }
    case 'YEARLY': {
      const year = start.year + index * rule.interval;
      const first = { year, month: 1, day: 1 };
      let dates: LocalDate[];
      if (rule.byMonth.length > 0) {
        dates = rule.byMonth.flatMap((month) => daysOfMonth(rule, year, month, start.day));
      } else if (rule.byDay.length > 0) {
        const inYear = yearWeekdays(year, rule.byDay);
        dates = rule.byMonthDay.length === 0 ? inYear : inYear.filter((date) => monthDays(date.year, date.month, rule.byMonthDay).includes(date.day));
      } else if (rule.byMonthDay.length > 0) {
        dates = Array.from({ length: 12 }, (_, offset) => offset + 1).flatMap((month) => monthDays(year, month, rule.byMonthDay).map((day) => ({ year, month, day })));
      } else {
        dates = start.day <= daysInMonth(year, start.month) ? [{ year, month: start.month, day: start.day }] : [];
      }
      return { first, dates: setPositions(rule, unique(dates)) };
    }
  }
}

/**
 * The local start of every occurrence a rule generates, in order: the event's start first, then the rule's
 * days after it, at the start's time of day. Stops once a period begins after `horizon`.
 */
export function* ruleStarts(event: CalendarEvent, horizon: LocalDate): Generator<LocalDateTime> {
  yield event.start;
  const rule = event.recurrence;
  if (rule === null) {
    return;
  }
  const start = dateOf(event.start);
  for (let index = 0; index < MAX_PERIODS; index += 1) {
    const { first, dates } = period(rule, index, start);
    if (compareDates(first, horizon) > 0) {
      return;
    }
    for (const date of dates) {
      if (compareDates(date, start) > 0) {
        yield atTime(date, event.start.hour, event.start.minute, event.start.second);
      }
    }
  }
}

/** One occurrence before edits: the local time the rule gave it, and when that is. */
export interface Expanded {
  readonly original: LocalDateTime;
  readonly start: number;
}

/**
 * An event's occurrences that start before `to`, before edits: the rule's (within COUNT and UNTIL), plus its
 * RDATEs, less its EXDATEs, by start. Every occurrence is on the wall clock of the event's zone.
 */
export function expandEvent(event: CalendarEvent, to: number): Expanded[] {
  const horizon = addDays(dateOf(toLocal(to, event.zone)), 2);
  const rule = event.recurrence;
  const out: Expanded[] = [];
  let produced = 0;
  for (const local of ruleStarts(event, horizon)) {
    const start = toInstant(local, event.zone);
    if (rule !== null && rule.until !== null && start > rule.until) {
      break;
    }
    produced += 1;
    if (start >= to) {
      break;
    }
    out.push({ original: local, start });
    if (rule !== null && rule.count !== null && produced >= rule.count) {
      break;
    }
  }
  for (const local of event.rdates) {
    const start = toInstant(local, event.zone);
    if (start < to && !out.some((entry) => sameLocal(entry.original, local))) {
      out.push({ original: local, start });
    }
  }
  return out
    .filter((entry) => !event.exdates.some((exdate) => sameLocal(exdate, entry.original)))
    .sort((a, b) => a.start - b.start || formatLocal(a.original).localeCompare(formatLocal(b.original)));
}

/** Whether the event has an occurrence the rule (or an RDATE) starts at this local time. */
export function hasOccurrence(event: CalendarEvent, original: LocalDateTime): boolean {
  return expandEvent(event, toInstant(original, event.zone) + DAY_MS).some((entry) => sameLocal(entry.original, original));
}
