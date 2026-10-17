import type { Calendar } from '../model/calendar.js';
import { formatDate } from '../time/civil.js';
import { dateOf } from '../time/local.js';
import { toLocal } from '../tz/convert.js';
import { mergeIntervals } from '../schedule/intervals.js';

export interface DayLoad {
  readonly date: string;
  readonly meetings: number;
  readonly meetingMinutes: number;
  /** The longest run of back-to-back meetings (gaps under `breakMinutes` do not break it), in minutes. */
  readonly longestStretch: number;
}

/** How heavy each day of `[from, to)` is, on the given wall clock: timed, busy occurrences only. */
export function meetingLoad(calendars: readonly Calendar[], from: number, to: number, zone: string, breakMinutes = 10): DayLoad[] {
  const days = new Map<string, { start: number; end: number }[]>();
  for (const calendar of calendars) {
    for (const occurrence of calendar.occurrences(from, to)) {
      if (occurrence.allDay || !calendar.get(occurrence.eventId).busy) {
        continue;
      }
      const day = formatDate(dateOf(toLocal(occurrence.start, zone)));
      days.set(day, [...(days.get(day) ?? []), { start: occurrence.start, end: occurrence.end }]);
    }
  }
  return [...days.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, spans]) => {
      const merged = mergeIntervals(spans.map((span) => ({ start: span.start, end: span.end + breakMinutes * 60_000 })));
      const longest = Math.max(0, ...merged.map((span) => Math.round((span.end - span.start) / 60_000) - breakMinutes));
      return {
        date,
        meetings: spans.length,
        meetingMinutes: Math.round(mergeIntervals(spans).reduce((sum, span) => sum + span.end - span.start, 0) / 60_000),
        longestStretch: longest,
      };
    });
}
