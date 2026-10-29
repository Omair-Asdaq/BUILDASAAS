import { formatRule } from './recurrence.js';
import type { CalendarEvent } from './event.js';
import { formatLocal } from '../time/local.js';

export interface FieldChange {
  readonly field: string;
  readonly before: string;
  readonly after: string;
}

function show(event: CalendarEvent, field: string): string {
  switch (field) {
    case 'start':
      return `${formatLocal(event.start)} ${event.zone}`;
    case 'recurrence':
      return event.recurrence === null ? 'does not repeat' : formatRule(event.recurrence);
    case 'attendees':
      return event.attendees.map((attendee) => attendee.email).join(', ');
    default:
      return String((event as unknown as Record<string, unknown>)[field] ?? '');
  }
}

/** What changed between two versions of an event, for update notices. */
export function eventChanges(before: CalendarEvent, after: CalendarEvent): FieldChange[] {
  const fields = ['title', 'start', 'durationMinutes', 'allDay', 'recurrence', 'location', 'description', 'busy', 'attendees'];
  return fields.map((field) => ({ field, before: show(before, field), after: show(after, field) })).filter((change) => change.before !== change.after);
}

/** Whether the change moves the event in time (attendees must answer again). */
export function isReschedule(changes: readonly FieldChange[]): boolean {
  return changes.some((change) => ['start', 'durationMinutes', 'allDay', 'recurrence'].includes(change.field));
}
