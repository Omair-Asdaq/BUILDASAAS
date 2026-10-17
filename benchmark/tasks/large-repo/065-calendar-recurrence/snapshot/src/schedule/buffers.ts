import type { Calendar } from '../model/calendar.js';
import type { Occurrence } from '../model/occurrence.js';

export interface TightConnection {
  readonly from: Occurrence;
  readonly to: Occurrence;
  /** Minutes between the first ending and the second starting. */
  readonly gapMinutes: number;
  readonly neededMinutes: number;
}

/**
 * Back-to-back occurrences in different places with too little time between them to travel: `travelMinutes`
 * says how long it takes between two locations (in either direction); unknown pairs need `defaultMinutes`.
 */
export function tightConnections(
  calendars: readonly Calendar[],
  from: number,
  to: number,
  travelMinutes: (a: string, b: string) => number | undefined,
  defaultMinutes = 15,
): TightConnection[] {
  const timed = calendars
    .flatMap((calendar) => calendar.occurrences(from, to).map((occurrence) => ({ occurrence, location: calendar.get(occurrence.eventId).location })))
    .filter((entry) => !entry.occurrence.allDay && entry.location !== '')
    .sort((a, b) => a.occurrence.start - b.occurrence.start);
  const out: TightConnection[] = [];
  for (let index = 1; index < timed.length; index += 1) {
    const previous = timed[index - 1];
    const next = timed[index];
    if (previous === undefined || next === undefined || previous.location === next.location) {
      continue;
    }
    const gap = Math.round((next.occurrence.start - previous.occurrence.end) / 60_000);
    const needed = travelMinutes(previous.location, next.location) ?? travelMinutes(next.location, previous.location) ?? defaultMinutes;
    if (gap >= 0 && gap < needed) {
      out.push({ from: previous.occurrence, to: next.occurrence, gapMinutes: gap, neededMinutes: needed });
    }
  }
  return out;
}
