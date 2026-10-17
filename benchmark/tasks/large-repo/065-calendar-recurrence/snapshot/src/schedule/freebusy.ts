import type { Calendar } from '../model/calendar.js';
import { clip, gaps, mergeIntervals, totalMinutes } from './intervals.js';
import type { Interval } from './intervals.js';

/** When the calendars are busy in `[from, to)`: the busy events' occurrences, clipped to the window and merged. */
export function busyIntervals(calendars: readonly Calendar[], from: number, to: number): Interval[] {
  const intervals: Interval[] = [];
  for (const calendar of calendars) {
    for (const occurrence of calendar.occurrences(from, to)) {
      if (!calendar.get(occurrence.eventId).busy) {
        continue;
      }
      const clipped = clip(occurrence, from, to);
      if (clipped !== null) {
        intervals.push(clipped);
      }
    }
  }
  return mergeIntervals(intervals);
}

export function freeIntervals(calendars: readonly Calendar[], from: number, to: number): Interval[] {
  return gaps(busyIntervals(calendars, from, to), from, to);
}

export interface FreeBusySummary {
  readonly busyMinutes: number;
  readonly freeMinutes: number;
  readonly busy: readonly Interval[];
}

export function freeBusy(calendars: readonly Calendar[], from: number, to: number): FreeBusySummary {
  const busy = busyIntervals(calendars, from, to);
  const busyMinutes = totalMinutes(busy);
  return { busy, busyMinutes, freeMinutes: Math.round((to - from) / 60_000) - busyMinutes };
}
