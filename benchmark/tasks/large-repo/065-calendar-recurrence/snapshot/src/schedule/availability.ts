import { CalendarError } from '../errors.js';
import type { Calendar } from '../model/calendar.js';
import { DAY_MS, addDays, compareDates, dayOfWeek } from '../time/civil.js';
import { atTime, dateOf } from '../time/local.js';
import { toInstant, toLocal } from '../tz/convert.js';
import { getZone } from '../tz/zones.js';
import { freeIntervals } from './freebusy.js';
import { intersect, mergeIntervals } from './intervals.js';
import type { Interval } from './intervals.js';

/** When someone works, on the wall clock of their zone, by weekday (0 Sunday … 6 Saturday). */
export interface WorkingHours {
  readonly zone: string;
  readonly days: Readonly<Partial<Record<number, { readonly start: string; readonly end: string }>>>;
}

/** Monday to Friday, 09:00 to 17:00. */
export function officeHours(zone: string): WorkingHours {
  const day = { start: '09:00', end: '17:00' };
  return { zone, days: { 1: day, 2: day, 3: day, 4: day, 5: day } };
}

function clockTime(text: string): { hour: number; minute: number } {
  const match = /^(\d{2}):(\d{2})$/.exec(text);
  if (match === null || Number(match[1]) > 24 || Number(match[2]) > 59) {
    throw new CalendarError('invalid_request', `'${text}' is not a time of day (HH:MM)`);
  }
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

/** The working intervals of `[from, to)`, day by day on the wall clock of the hours' zone. */
export function workingIntervals(hours: WorkingHours, from: number, to: number): Interval[] {
  const zone = getZone(hours.zone);
  const out: Interval[] = [];
  let date = dateOf(toLocal(from - DAY_MS, zone));
  const last = dateOf(toLocal(to + DAY_MS, zone));
  while (compareDates(date, last) <= 0) {
    const day = hours.days[dayOfWeek(date)];
    if (day !== undefined) {
      const open = clockTime(day.start);
      const close = clockTime(day.end);
      const start = toInstant(atTime(date, open.hour, open.minute), zone);
      const end = close.hour === 24 ? toInstant(atTime(addDays(date, 1), 0), zone) : toInstant(atTime(date, close.hour, close.minute), zone);
      const clippedStart = Math.max(start, from);
      const clippedEnd = Math.min(end, to);
      if (clippedStart < clippedEnd) {
        out.push({ start: clippedStart, end: clippedEnd });
      }
    }
    date = addDays(date, 1);
  }
  return mergeIntervals(out);
}

export interface SlotRequest {
  readonly from: number;
  readonly to: number;
  readonly durationMinutes: number;
  /** Slots start on multiples of this many minutes past the hour (on the hours' wall clock). */
  readonly stepMinutes?: number;
  readonly hours: WorkingHours;
}

/** Slots of the requested length, inside working hours, when none of the calendars is busy. */
export function availableSlots(calendars: readonly Calendar[], request: SlotRequest): Interval[] {
  const step = request.stepMinutes ?? 30;
  const length = request.durationMinutes * 60_000;
  const open = intersect(workingIntervals(request.hours, request.from, request.to), freeIntervals(calendars, request.from, request.to));
  const out: Interval[] = [];
  for (const window of open) {
    let start = window.start;
    const local = toLocal(start, request.hours.zone);
    const offset = (local.minute % step) * 60_000 + local.second * 1000;
    if (offset !== 0) {
      start += step * 60_000 - offset;
    }
    for (; start + length <= window.end; start += step * 60_000) {
      out.push({ start, end: start + length });
    }
  }
  return out;
}

/** Slots that suit everyone: each person's calendars and working hours. */
export function commonSlots(
  people: readonly { calendars: readonly Calendar[]; hours: WorkingHours }[],
  request: Omit<SlotRequest, 'hours'> & { zone: string },
): Interval[] {
  if (people.length === 0) {
    return [];
  }
  let open: Interval[] = [{ start: request.from, end: request.to }];
  for (const person of people) {
    open = intersect(open, intersect(workingIntervals(person.hours, request.from, request.to), freeIntervals(person.calendars, request.from, request.to)));
  }
  const step = (request.stepMinutes ?? 30) * 60_000;
  const length = request.durationMinutes * 60_000;
  const out: Interval[] = [];
  for (const window of open) {
    const local = toLocal(window.start, request.zone);
    let start = window.start + ((step - (((local.minute * 60_000 + local.second * 1000) % step) || step)) % step);
    for (; start + length <= window.end; start += step) {
      out.push({ start, end: start + length });
    }
  }
  return out;
}
