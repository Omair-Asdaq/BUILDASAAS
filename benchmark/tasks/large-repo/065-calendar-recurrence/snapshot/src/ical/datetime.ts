import { CalendarError } from '../errors.js';
import { localDateTime } from '../time/local.js';
import type { LocalDateTime } from '../time/local.js';
import { toLocal } from '../tz/convert.js';

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** `20240310T090000`, a local date-time with no zone. */
export function formatIcalLocal(value: LocalDateTime): string {
  return `${pad(value.year, 4)}${pad(value.month)}${pad(value.day)}T${pad(value.hour)}${pad(value.minute)}${pad(value.second)}`;
}

/** `20240310`, a date. */
export function formatIcalDate(value: { year: number; month: number; day: number }): string {
  return `${pad(value.year, 4)}${pad(value.month)}${pad(value.day)}`;
}

export function formatIcalUtc(instant: number): string {
  return new Date(instant).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/**
 * Reads a DATE-TIME or DATE value. A value ending in `Z` is UTC and comes back as a local time in UTC with
 * `utc: true`; a DATE comes back at midnight with `date: true`.
 */
export function parseIcalDateTime(value: string): { local: LocalDateTime; utc: boolean; date: boolean } {
  const dateTime = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(value);
  if (dateTime !== null) {
    const [, y, m, d, h, mi, s, z] = dateTime;
    return { local: localDateTime(Number(y), Number(m), Number(d), Number(h), Number(mi), Number(s)), utc: z === 'Z', date: false };
  }
  const date = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (date !== null) {
    return { local: localDateTime(Number(date[1]), Number(date[2]), Number(date[3])), utc: false, date: true };
  }
  throw new CalendarError('invalid_ical', `'${value}' is not a date or date-time`);
}

/** A UTC instant written in a zone's local time, for values that must carry a TZID. */
export function icalLocalIn(instant: number, zone: string): string {
  return formatIcalLocal(toLocal(instant, zone));
}
