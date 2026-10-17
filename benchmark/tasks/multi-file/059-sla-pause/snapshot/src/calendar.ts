import { DAY, MINUTE, dayOf, startOfUtcDay } from './clock.js';
import { SlaError } from './errors.js';

export interface Hours {
  /** `09:00`. */
  readonly start: string;
  /** `17:00`; `24:00` for midnight. */
  readonly end: string;
}

export interface CalendarSpec {
  /** Working hours by weekday, 0 for Sunday to 6 for Saturday, in UTC; a weekday not listed is closed. */
  readonly hours: Readonly<Partial<Record<number, Hours>>>;
  /** Days off, like `2026-12-25`. */
  readonly holidays?: readonly string[];
}

export interface Window {
  readonly start: number;
  readonly end: number;
}

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY_TEXT = /^\d{4}-\d{2}-\d{2}$/;

function minutesOf(text: string, weekday: number): number {
  if (text === '24:00') {
    return 24 * 60;
  }
  const match = TIME.exec(text);
  if (match === null) {
    throw new SlaError('invalid_calendar', `weekday ${String(weekday)}: '${text}' is not a time like 09:00`);
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

/** When work is done: working hours per weekday, less holidays, in UTC. */
export class BusinessCalendar {
  private readonly hours = new Map<number, { start: number; end: number }>();
  private readonly holidays: ReadonlySet<string>;

  constructor(spec: CalendarSpec) {
    for (const [key, hours] of Object.entries(spec.hours)) {
      const weekday = Number(key);
      if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6 || hours === undefined) {
        throw new SlaError('invalid_calendar', `'${key}' is not a weekday from 0 (Sunday) to 6 (Saturday)`);
      }
      const start = minutesOf(hours.start, weekday);
      const end = minutesOf(hours.end, weekday);
      if (start >= end) {
        throw new SlaError('invalid_calendar', `weekday ${key}: work ends at ${hours.end}, before it starts at ${hours.start}`);
      }
      this.hours.set(weekday, { start, end });
    }
    if (this.hours.size === 0) {
      throw new SlaError('invalid_calendar', 'a calendar needs working hours on at least one weekday');
    }
    for (const holiday of spec.holidays ?? []) {
      if (!DAY_TEXT.test(holiday)) {
        throw new SlaError('invalid_calendar', `'${holiday}' is not a day like 2026-12-25`);
      }
    }
    this.holidays = new Set(spec.holidays ?? []);
  }

  /** The working hours of the UTC day that starts at `dayStart`; null when the day is closed. */
  window(dayStart: number): Window | null {
    const hours = this.hours.get(new Date(dayStart).getUTCDay());
    if (hours === undefined || this.holidays.has(dayOf(dayStart))) {
      return null;
    }
    return { start: dayStart + hours.start * MINUTE, end: dayStart + hours.end * MINUTE };
  }

  isWorking(time: number): boolean {
    const window = this.window(startOfUtcDay(time));
    return window !== null && time >= window.start && time < window.end;
  }

  /** The first working moment at or after `time`. */
  nextWorking(time: number): number {
    for (let day = startOfUtcDay(time), guard = 0; guard < 3660; day += DAY, guard += 1) {
      const window = this.window(day);
      if (window !== null && window.end > time) {
        return Math.max(window.start, time);
      }
    }
    throw new SlaError('invalid_calendar', 'the calendar has no working time in the next ten years');
  }
}

const ALL_DAY: Hours = { start: '00:00', end: '24:00' };

/** Every minute of every day, for policies that run around the clock. */
export const AROUND_THE_CLOCK = new BusinessCalendar({
  hours: { 0: ALL_DAY, 1: ALL_DAY, 2: ALL_DAY, 3: ALL_DAY, 4: ALL_DAY, 5: ALL_DAY, 6: ALL_DAY },
});
