import type { Clock } from '../clock.js';
import { MINUTE_MS } from '../time/civil.js';
import { resolveLocal, toInstant } from '../tz/convert.js';
import type { CalendarEvent } from './event.js';

export interface EventWarning {
  readonly code: 'in_the_past' | 'very_long' | 'skipped_time' | 'repeated_time' | 'late_reminder';
  readonly message: string;
}

/** Things worth telling someone about the event they are saving. None of them stops it being saved. */
export function eventWarnings(event: CalendarEvent, clock: Clock): EventWarning[] {
  const out: EventWarning[] = [];
  const start = toInstant(event.start, event.zone);
  if (event.recurrence === null && start + event.durationMinutes * MINUTE_MS < clock.now()) {
    out.push({ code: 'in_the_past', message: 'the event is over already' });
  }
  if (!event.allDay && event.durationMinutes > 12 * 60) {
    out.push({ code: 'very_long', message: `the event lasts ${Math.round(event.durationMinutes / 60)} hours` });
  }
  const resolution = resolveLocal(event.start, event.zone);
  if (resolution.kind === 'gap') {
    out.push({ code: 'skipped_time', message: `the clocks skip that time in ${event.zone}: it starts an hour later` });
  } else if (resolution.kind === 'overlap') {
    out.push({ code: 'repeated_time', message: `that time happens twice in ${event.zone}: it starts the first time` });
  }
  if (event.reminders.some((minutes) => minutes > 7 * 24 * 60)) {
    out.push({ code: 'late_reminder', message: 'a reminder is more than a week before the start' });
  }
  return out;
}
