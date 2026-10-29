import type { Calendar } from '../model/calendar.js';
import type { Occurrence } from '../model/occurrence.js';

export interface Conflict {
  readonly first: Occurrence;
  readonly second: Occurrence;
  readonly overlapMinutes: number;
}

/**
 * Busy, timed occurrences in `[from, to)` that overlap each other, across the calendars given. Each pair once,
 * the earlier occurrence first.
 */
export function conflicts(calendars: readonly Calendar[], from: number, to: number): Conflict[] {
  const occurrences: Occurrence[] = [];
  for (const calendar of calendars) {
    for (const occurrence of calendar.occurrences(from, to)) {
      if (!occurrence.allDay && calendar.get(occurrence.eventId).busy) {
        occurrences.push(occurrence);
      }
    }
  }
  occurrences.sort((a, b) => a.start - b.start || a.end - b.end || a.eventId.localeCompare(b.eventId));
  const out: Conflict[] = [];
  for (let i = 0; i < occurrences.length; i += 1) {
    const first = occurrences[i] as Occurrence;
    for (let j = i + 1; j < occurrences.length; j += 1) {
      const second = occurrences[j] as Occurrence;
      if (second.start >= first.end) {
        break;
      }
      out.push({ first, second, overlapMinutes: Math.round((Math.min(first.end, second.end) - second.start) / 60_000) });
    }
  }
  return out;
}
