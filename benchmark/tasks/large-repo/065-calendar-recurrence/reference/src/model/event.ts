import { CalendarError } from '../errors.js';
import { localDateTime, parseLocal } from '../time/local.js';
import type { LocalDateTime } from '../time/local.js';
import { getZone } from '../tz/zones.js';
import { toRule } from './recurrence.js';
import type { RecurrenceRule } from './recurrence.js';

export type ResponseStatus = 'needs-action' | 'accepted' | 'declined' | 'tentative';

export interface Attendee {
  readonly email: string;
  status: ResponseStatus;
  readonly optional: boolean;
}

/** One occurrence changed: named by the local time the rule gave it, in the event's zone. */
export interface OccurrenceEdit {
  readonly originalStart: LocalDateTime;
  readonly start?: LocalDateTime;
  readonly durationMinutes?: number;
  readonly title?: string;
  readonly cancelled?: boolean;
}

export interface OccurrenceChanges {
  start?: LocalDateTime | string;
  durationMinutes?: number;
  title?: string;
  cancelled?: boolean;
}

export interface CalendarEvent {
  readonly id: string;
  readonly uid: string;
  title: string;
  /** The zone the start is written in. */
  zone: string;
  start: LocalDateTime;
  durationMinutes: number;
  allDay: boolean;
  recurrence: RecurrenceRule | null;
  location: string;
  description: string;
  /** Whether the event makes its calendar busy (a reminder to self need not). */
  busy: boolean;
  /** Minutes before each occurrence to remind at. */
  reminders: number[];
  organizer: string | null;
  attendees: Attendee[];
  /** Local times in the event's zone whose occurrences are removed. */
  exdates: LocalDateTime[];
  /** Local times in the event's zone that are occurrences too. */
  rdates: LocalDateTime[];
  /** Occurrences changed one at a time. */
  edits: OccurrenceEdit[];
}

export interface EventInput {
  title: string;
  zone?: string;
  start: LocalDateTime | string;
  durationMinutes?: number;
  allDay?: boolean;
  recurrence?: string | RecurrenceRule | null;
  location?: string;
  description?: string;
  busy?: boolean;
  reminders?: readonly number[];
  organizer?: string | null;
  attendees?: readonly (string | { email: string; optional?: boolean })[];
  uid?: string;
  exdates?: readonly (LocalDateTime | string)[];
  rdates?: readonly (LocalDateTime | string)[];
  edits?: readonly OccurrenceEdit[];
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function checkEmail(email: string): string {
  if (!EMAIL.test(email)) {
    throw new CalendarError('invalid_event', `'${email}' is not an email address`);
  }
  return email.toLowerCase();
}

/** Checks one occurrence's changes; returns them normalized. */
export function checkChanges(changes: OccurrenceChanges): Omit<OccurrenceEdit, 'originalStart'> {
  const out: { start?: LocalDateTime; durationMinutes?: number; title?: string; cancelled?: boolean } = {};
  if (changes.start !== undefined) {
    out.start = toLocalStart(changes.start);
  }
  if (changes.durationMinutes !== undefined) {
    if (!Number.isInteger(changes.durationMinutes) || changes.durationMinutes <= 0) {
      throw new CalendarError('invalid_event', 'an occurrence lasts a whole number of minutes, at least one');
    }
    out.durationMinutes = changes.durationMinutes;
  }
  if (changes.title !== undefined) {
    if (changes.title.trim() === '') {
      throw new CalendarError('invalid_event', 'an occurrence needs a title');
    }
    out.title = changes.title.trim();
  }
  if (changes.cancelled !== undefined) {
    out.cancelled = changes.cancelled;
  }
  return out;
}

/** A local date-time given as text or as fields, checked. */
export function toLocalStart(start: LocalDateTime | string): LocalDateTime {
  return typeof start === 'string' ? parseLocal(start) : localDateTime(start.year, start.month, start.day, start.hour, start.minute, start.second ?? 0);
}

/** Checks an event's fields; returns them normalized. All-day events start at midnight and last whole days. */
export function checkEvent(input: EventInput, defaultZone: string): Omit<CalendarEvent, 'id' | 'uid'> {
  if (typeof input.title !== 'string' || input.title.trim() === '') {
    throw new CalendarError('invalid_event', 'an event needs a title');
  }
  const zone = input.zone ?? defaultZone;
  getZone(zone);
  const start = toLocalStart(input.start);
  const allDay = input.allDay ?? false;
  const durationMinutes = input.durationMinutes ?? (allDay ? 1440 : 60);
  if (!Number.isInteger(durationMinutes) || durationMinutes <= 0) {
    throw new CalendarError('invalid_event', 'an event lasts a whole number of minutes, at least one');
  }
  if (allDay && (start.hour !== 0 || start.minute !== 0 || durationMinutes % 1440 !== 0)) {
    throw new CalendarError('invalid_event', 'an all-day event starts at midnight and lasts whole days');
  }
  const reminders = [...(input.reminders ?? [])];
  if (reminders.some((minutes) => !Number.isInteger(minutes) || minutes < 0)) {
    throw new CalendarError('invalid_event', 'reminders are whole minutes before the start');
  }
  const organizer = input.organizer === undefined || input.organizer === null ? null : checkEmail(input.organizer);
  const attendees = (input.attendees ?? []).map((attendee): Attendee => {
    const entry = typeof attendee === 'string' ? { email: attendee } : attendee;
    return { email: checkEmail(entry.email), status: 'needs-action', optional: entry.optional ?? false };
  });
  return {
    title: input.title.trim(),
    zone,
    start,
    durationMinutes,
    allDay,
    recurrence: toRule(input.recurrence),
    location: input.location ?? '',
    description: input.description ?? '',
    busy: input.busy ?? true,
    reminders: [...new Set(reminders)].sort((a, b) => b - a),
    organizer,
    attendees,
    exdates: (input.exdates ?? []).map(toLocalStart),
    rdates: (input.rdates ?? []).map(toLocalStart),
    edits: (input.edits ?? []).map((edit) => ({ ...edit, originalStart: toLocalStart(edit.originalStart) })),
  };
}
