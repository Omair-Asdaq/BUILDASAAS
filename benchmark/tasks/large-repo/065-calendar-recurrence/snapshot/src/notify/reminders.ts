import type { Calendar } from '../model/calendar.js';
import { MINUTE_MS } from '../time/civil.js';

export interface DueReminder {
  readonly calendarId: string;
  readonly eventId: string;
  readonly title: string;
  readonly occurrenceStart: number;
  /** When to remind. */
  readonly at: number;
  readonly minutesBefore: number;
}

/** The reminders due in `[from, to)`, across calendars, by time then event. */
export function dueReminders(calendars: readonly Calendar[], from: number, to: number): DueReminder[] {
  const out: DueReminder[] = [];
  for (const calendar of calendars) {
    const lead = Math.max(0, ...calendar.events().flatMap((event) => event.reminders));
    for (const occurrence of calendar.occurrences(from, to + lead * MINUTE_MS + 1)) {
      for (const minutes of calendar.get(occurrence.eventId).reminders) {
        const at = occurrence.start - minutes * MINUTE_MS;
        if (at >= from && at < to) {
          out.push({ calendarId: calendar.id, eventId: occurrence.eventId, title: occurrence.title, occurrenceStart: occurrence.start, at, minutesBefore: minutes });
        }
      }
    }
  }
  return out.sort((a, b) => a.at - b.at || a.eventId.localeCompare(b.eventId) || b.minutesBefore - a.minutesBefore);
}

/** The text a reminder shows: "Standup in 10 minutes". */
export function reminderText(reminder: DueReminder): string {
  if (reminder.minutesBefore === 0) {
    return `${reminder.title} is starting`;
  }
  const hours = reminder.minutesBefore % 60 === 0 ? reminder.minutesBefore / 60 : null;
  const span = hours === null ? `${reminder.minutesBefore} minutes` : hours === 1 ? '1 hour' : `${hours} hours`;
  return `${reminder.title} in ${span}`;
}
