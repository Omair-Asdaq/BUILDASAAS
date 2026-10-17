import { CalendarError } from '../errors.js';
import type { Calendar } from '../model/calendar.js';
import type { CalendarEvent, ResponseStatus } from '../model/event.js';

/** An attendee answers an invitation. */
export function respond(calendar: Calendar, eventId: string, email: string, status: ResponseStatus): CalendarEvent {
  const event = calendar.get(eventId);
  const attendee = event.attendees.find((candidate) => candidate.email === email.toLowerCase());
  if (attendee === undefined) {
    throw new CalendarError('not_found', `${email} is not invited to ${eventId}`);
  }
  attendee.status = status;
  return event;
}

export interface Invitation {
  readonly calendarId: string;
  readonly eventId: string;
  readonly title: string;
  readonly organizer: string | null;
  readonly status: ResponseStatus;
}

/** The events someone is invited to, across calendars, in the order they were added. */
export function invitationsFor(calendars: readonly Calendar[], email: string): Invitation[] {
  const wanted = email.toLowerCase();
  return calendars.flatMap((calendar) =>
    calendar.events().flatMap((event) => {
      const attendee = event.attendees.find((candidate) => candidate.email === wanted);
      return attendee === undefined ? [] : [{ calendarId: calendar.id, eventId: event.id, title: event.title, organizer: event.organizer, status: attendee.status }];
    }),
  );
}

export function attendance(event: CalendarEvent): Record<ResponseStatus, number> {
  const out: Record<ResponseStatus, number> = { 'needs-action': 0, accepted: 0, declined: 0, tentative: 0 };
  for (const attendee of event.attendees) {
    out[attendee.status] += 1;
  }
  return out;
}

/** Whether enough required attendees have accepted for the meeting to go ahead. */
export function quorum(event: CalendarEvent, share = 0.5): boolean {
  const required = event.attendees.filter((attendee) => !attendee.optional);
  if (required.length === 0) {
    return true;
  }
  return required.filter((attendee) => attendee.status === 'accepted').length / required.length >= share;
}
