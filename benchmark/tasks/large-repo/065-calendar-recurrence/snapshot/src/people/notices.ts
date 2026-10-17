import type { CalendarEvent } from '../model/event.js';
import { MINUTE_MS } from '../time/civil.js';
import { describeRule } from '../model/recurrence.js';
import { formatInstant, toInstant } from '../tz/convert.js';
import type { Directory } from './directory.js';

/** An invitation as each attendee reads it: the times on their own clock, when the directory knows their zone. */
export function invitationText(event: CalendarEvent, email: string, directory: Directory | null): string {
  let zone = event.zone;
  try {
    zone = directory?.get(email).zone ?? event.zone;
  } catch {
    zone = event.zone;
  }
  const start = toInstant(event.start, event.zone);
  const end = start + event.durationMinutes * MINUTE_MS;
  const lines = [
    `You are invited to ${event.title}`,
    `When: ${formatInstant(start, zone)} to ${formatInstant(end, zone)} (${zone})`,
  ];
  if (event.recurrence !== null) {
    lines.push(`Repeats: ${describeRule(event.recurrence)}`);
  }
  if (event.location !== '') {
    lines.push(`Where: ${event.location}`);
  }
  if (event.organizer !== null) {
    lines.push(`Organizer: ${event.organizer}`);
  }
  return lines.join('\n');
}

export function cancellationText(event: CalendarEvent): string {
  return `${event.title} has been cancelled.`;
}
