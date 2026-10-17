import type { Calendar } from '../model/calendar.js';
import type { CalendarEvent } from '../model/event.js';
import { addDays } from '../time/civil.js';
import { atTime } from '../time/local.js';

/** A copy of an event in another calendar (or the same), optionally moved by whole days on its wall clock. */
export function copyEvent(source: Calendar, eventId: string, target: Calendar, shiftDays = 0): CalendarEvent {
  const event = source.get(eventId);
  const day = addDays(event.start, shiftDays);
  return target.add({
    title: event.title,
    zone: event.zone,
    start: atTime(day, event.start.hour, event.start.minute, event.start.second),
    durationMinutes: event.durationMinutes,
    allDay: event.allDay,
    recurrence: event.recurrence,
    location: event.location,
    description: event.description,
    busy: event.busy,
    reminders: event.reminders,
    organizer: event.organizer,
    attendees: event.attendees.map((attendee) => ({ email: attendee.email, optional: attendee.optional })),
  });
}
