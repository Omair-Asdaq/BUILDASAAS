import type { Clock } from '../clock.js';
import type { Calendar } from '../model/calendar.js';
import { dueReminders, reminderText } from './reminders.js';
import type { DueReminder } from './reminders.js';

export type Sender = (reminder: DueReminder, text: string) => void;

/**
 * Sends reminders as the clock moves: each `tick` sends what came due since the last tick, once. The first
 * tick looks back no further than `lookbackMs`, so a restarted queue does not replay a day of reminders.
 */
export class ReminderQueue {
  private lastTick: number | null = null;
  private readonly sent = new Set<string>();

  constructor(
    private readonly calendars: readonly Calendar[],
    private readonly clock: Clock,
    private readonly send: Sender,
    private readonly lookbackMs = 5 * 60_000,
  ) {}

  tick(): number {
    const now = this.clock.now();
    const from = this.lastTick ?? now - this.lookbackMs;
    this.lastTick = now;
    if (now <= from) {
      return 0;
    }
    let count = 0;
    for (const reminder of dueReminders(this.calendars, from, now + 1)) {
      const key = `${reminder.calendarId}|${reminder.eventId}|${reminder.occurrenceStart}|${reminder.minutesBefore}`;
      if (this.sent.has(key) || reminder.at > now) {
        continue;
      }
      this.sent.add(key);
      this.send(reminder, reminderText(reminder));
      count += 1;
    }
    return count;
  }
}
