import type { Calendar } from '../model/calendar.js';
import { toLocal } from '../tz/convert.js';
import { workingIntervals } from './availability.js';
import type { WorkingHours } from './availability.js';
import { freeIntervals } from './freebusy.js';
import { intersect } from './intervals.js';
import type { Interval } from './intervals.js';

/** Free stretches inside working hours at least `minimumMinutes` long: time to protect for deep work. */
export function focusBlocks(calendars: readonly Calendar[], hours: WorkingHours, from: number, to: number, minimumMinutes = 120): Interval[] {
  return intersect(workingIntervals(hours, from, to), freeIntervals(calendars, from, to)).filter((interval) => interval.end - interval.start >= minimumMinutes * 60_000);
}

/** Books the focus blocks found as non-recurring "Focus time" events; returns how many. */
export function protectFocus(calendar: Calendar, hours: WorkingHours, from: number, to: number, minimumMinutes = 120): number {
  const blocks = focusBlocks([calendar], hours, from, to, minimumMinutes);
  for (const block of blocks) {
    calendar.add({ title: 'Focus time', zone: hours.zone, start: toLocal(block.start, hours.zone), durationMinutes: Math.round((block.end - block.start) / 60_000) });
  }
  return blocks.length;
}
