import type { Calendar } from '../model/calendar.js';
import type { CalendarEvent } from '../model/event.js';

export interface EventQuery {
  /** Words that must all appear in the title, location or description (ignoring case). */
  readonly text?: string;
  readonly attendee?: string;
  readonly location?: string;
  /** Only events with an occurrence in this window. */
  readonly from?: number;
  readonly to?: number;
}

export function searchEvents(calendars: readonly Calendar[], query: EventQuery): { calendarId: string; event: CalendarEvent }[] {
  const words = (query.text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  return calendars.flatMap((calendar) => {
    const inWindow =
      query.from !== undefined && query.to !== undefined ? new Set(calendar.occurrences(query.from, query.to).map((occurrence) => occurrence.eventId)) : null;
    return calendar
      .events()
      .filter((event) => {
        const haystack = `${event.title} ${event.location} ${event.description}`.toLowerCase();
        return (
          words.every((word) => haystack.includes(word)) &&
          (query.attendee === undefined || event.attendees.some((attendee) => attendee.email === query.attendee?.toLowerCase())) &&
          (query.location === undefined || event.location.toLowerCase().includes(query.location.toLowerCase())) &&
          (inWindow === null || inWindow.has(event.id))
        );
      })
      .map((event) => ({ calendarId: calendar.id, event }));
  });
}
