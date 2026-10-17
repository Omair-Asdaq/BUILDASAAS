import type { Booking } from './bookings.js';
import { rrule } from './recurrence.js';
import type { Resource } from './resources.js';
import { icsTime } from './time.js';

/** iCalendar text escapes backslashes, semicolons, commas and newlines. */
export function escapeText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}

/**
 * A booking as an iCalendar file: one VEVENT, with an RRULE when it repeats and an EXDATE per cancelled
 * occurrence, then one VEVENT per moved occurrence. Lines end with CRLF.
 */
export function toIcs(booking: Booking, resource: Resource): string {
  const uid = `UID:${booking.id}@rooms.example`;
  const summary = `SUMMARY:${escapeText(booking.title)}`;
  const location = `LOCATION:${escapeText(resource.name)}`;
  const event = [
    'BEGIN:VEVENT',
    uid,
    `DTSTART:${icsTime(booking.start)}`,
    `DTEND:${icsTime(booking.start + booking.durationMs)}`,
    summary,
    location,
  ];
  if (booking.rule !== undefined) {
    event.push(`RRULE:${rrule(booking.rule)}`);
  }
  for (const start of [...booking.cancelledStarts].sort((a, b) => a - b)) {
    event.push(`EXDATE:${icsTime(start)}`);
  }
  if (booking.status === 'cancelled') {
    event.push('STATUS:CANCELLED');
  }
  event.push('END:VEVENT');
  for (const move of [...booking.moves].sort((a, b) => a.from - b.from)) {
    event.push(
      'BEGIN:VEVENT',
      uid,
      `RECURRENCE-ID:${icsTime(move.from)}`,
      `DTSTART:${icsTime(move.to)}`,
      `DTEND:${icsTime(move.to + booking.durationMs)}`,
      summary,
      location,
      'END:VEVENT',
    );
  }
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//rooms//bookings//EN', ...event, 'END:VCALENDAR'].join('\r\n');
}
