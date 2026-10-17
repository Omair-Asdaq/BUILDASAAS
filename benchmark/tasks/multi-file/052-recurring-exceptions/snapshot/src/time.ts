import { BookingError } from './errors.js';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const WEEK = 7 * DAY;

/** A stretch of time, from `start` up to but not including `end`. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

const PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** `2026-03-16T09:00`: how times are written throughout, always read as UTC. */
export function formatTime(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16);
}

export function at(text: string): number {
  const match = PATTERN.exec(text);
  if (match === null) {
    throw new BookingError('invalid_time', `'${text}' is not a time like 2026-03-16T09:00`);
  }
  const [, year, month, day, hour, minute] = match.map(Number);
  const ms = Date.UTC(year, month - 1, day, hour, minute);
  if (formatTime(ms) !== text) {
    throw new BookingError('invalid_time', `'${text}' is not a real time`);
  }
  return ms;
}

/** `09:00`. */
export function clockTime(ms: number): string {
  return formatTime(ms).slice(11);
}

/** 1 for Monday … 7 for Sunday. */
export function weekdayOf(ms: number): number {
  const day = new Date(ms).getUTCDay();
  return day === 0 ? 7 : day;
}

export function startOfDay(ms: number): number {
  return ms - (ms % DAY);
}

/** `20260316T090000Z`: a time as iCalendar writes it. */
export function icsTime(ms: number): string {
  return `${new Date(ms).toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`;
}

export function overlaps(a: Span, b: Span): boolean {
  return a.start < b.end && b.start < a.end;
}
