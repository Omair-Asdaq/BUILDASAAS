import type { Booking } from './bookings.js';
import { rrule } from './recurrence.js';
import type { Resource } from './resources.js';
import { icsTime } from './time.js';

/** iCalendar text escapes backslashes, semicolons, commas and newlines. */
export function escapeText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}

/** A booking as an iCalendar file: one VEVENT, with an RRULE when it repeats. Lines end with CRLF. */
export function toIcs(booking: Booking, resource: Resource): string {
  const event = [
    'BEGIN:VEVENT',
    `UID:${booking.id}@rooms.example`,
    `DTSTART:${icsTime(booking.start)}`,
    `DTEND:${icsTime(booking.start + booking.durationMs)}`,
    `SUMMARY:${escapeText(booking.title)}`,
    `LOCATION:${escapeText(resource.name)}`,
  ];
  if (booking.rule !== undefined) {
    event.push(`RRULE:${rrule(booking.rule)}`);
  }
  if (booking.status === 'cancelled') {
    event.push('STATUS:CANCELLED');
  }
  event.push('END:VEVENT');
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//rooms//bookings//EN', ...event, 'END:VCALENDAR'].join('\r\n');
}
