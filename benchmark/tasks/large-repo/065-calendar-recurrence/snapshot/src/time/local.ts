import { CalendarError } from '../errors.js';
import { DAY_MS, HOUR_MS, MINUTE_MS, checkDate, civilFromDays, daysFromCivil } from './civil.js';
import type { LocalDate } from './civil.js';

/** A wall-clock date and time, with no zone. */
export interface LocalDateTime extends LocalDate {
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

export function localDateTime(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): LocalDateTime {
  checkDate({ year, month, day });
  if (![hour, minute, second].every(Number.isInteger) || hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    throw new CalendarError('invalid_time', `${hour}:${minute}:${second} is not a time of day`);
  }
  return { year, month, day, hour, minute, second };
}

/** Parses `2024-03-10T09:30` or `2024-03-10T09:30:15` (a space works instead of `T`). */
export function parseLocal(text: string): LocalDateTime {
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text.trim());
  if (match === null) {
    throw new CalendarError('invalid_date', `'${text}' is not a local date-time (YYYY-MM-DDTHH:MM)`);
  }
  return localDateTime(Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6] ?? 0));
}

/** `2024-03-10T09:30`, with `:SS` only when the seconds are not zero. */
export function formatLocal(value: LocalDateTime): string {
  const pad = (n: number, width = 2) => String(n).padStart(width, '0');
  const seconds = value.second === 0 ? '' : `:${pad(value.second)}`;
  return `${pad(value.year, 4)}-${pad(value.month)}-${pad(value.day)}T${pad(value.hour)}:${pad(value.minute)}${seconds}`;
}

/** The local date-time read as if it were UTC: what wall-clock arithmetic works on. */
export function naiveMs(value: LocalDateTime): number {
  return daysFromCivil(value.year, value.month, value.day) * DAY_MS + value.hour * HOUR_MS + value.minute * MINUTE_MS + value.second * 1000;
}

export function fromNaiveMs(ms: number): LocalDateTime {
  const days = Math.floor(ms / DAY_MS);
  const rest = ms - days * DAY_MS;
  const date = civilFromDays(days);
  return {
    ...date,
    hour: Math.floor(rest / HOUR_MS),
    minute: Math.floor((rest % HOUR_MS) / MINUTE_MS),
    second: Math.floor((rest % MINUTE_MS) / 1000),
  };
}

export function compareLocal(a: LocalDateTime, b: LocalDateTime): number {
  return naiveMs(a) - naiveMs(b);
}

export function sameLocal(a: LocalDateTime, b: LocalDateTime): boolean {
  return compareLocal(a, b) === 0;
}

/** Wall-clock arithmetic: the time `minutes` later on the clock face, whatever the zone does. */
export function addLocalMinutes(value: LocalDateTime, minutes: number): LocalDateTime {
  return fromNaiveMs(naiveMs(value) + minutes * MINUTE_MS);
}

export function atTime(date: LocalDate, hour: number, minute = 0, second = 0): LocalDateTime {
  return localDateTime(date.year, date.month, date.day, hour, minute, second);
}

export function dateOf(value: LocalDateTime): LocalDate {
  return { year: value.year, month: value.month, day: value.day };
}

/** Minutes since midnight. */
export function minuteOfDay(value: LocalDateTime): number {
  return value.hour * 60 + value.minute;
}
