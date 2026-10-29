import type { Clock } from '../clock.js';
import { CalendarError } from '../errors.js';
import { MINUTE_MS } from '../time/civil.js';
import { formatLocal, sameLocal } from '../time/local.js';
import type { LocalDateTime } from '../time/local.js';
import { toInstant } from '../tz/convert.js';
import { checkChanges, checkEvent, toLocalStart } from './event.js';
import type { CalendarEvent, EventInput, OccurrenceChanges, OccurrenceEdit } from './event.js';
import { expandEvent, hasOccurrence } from './expand.js';
import { Sequence, makeUid } from './ids.js';
import { compareOccurrences } from './occurrence.js';
import type { Occurrence } from './occurrence.js';

export type CalendarChange = { readonly kind: 'added' | 'updated' | 'removed'; readonly eventId: string };

/** A named set of events in a default zone. */
export class Calendar {
  private readonly eventMap = new Map<string, CalendarEvent>();
  private readonly ids = new Sequence('ev');
  private readonly listeners = new Set<(change: CalendarChange) => void>();

  constructor(
    readonly id: string,
    public name: string,
    readonly defaultZone: string,
    readonly clock: Clock,
  ) {}

  onChange(listener: (change: CalendarChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(change: CalendarChange): void {
    for (const listener of this.listeners) {
      listener(change);
    }
  }

  add(input: EventInput & { id?: string }): CalendarEvent {
    const fields = checkEvent(input, this.defaultZone);
    const id = input.id ?? this.ids.next();
    if (this.eventMap.has(id)) {
      throw new CalendarError('duplicate', `event ${id} already exists`);
    }
    this.ids.saw(id);
    const event: CalendarEvent = { ...fields, id, uid: input.uid ?? makeUid(this.id, id) };
    this.eventMap.set(id, event);
    this.changed({ kind: 'added', eventId: id });
    return event;
  }

  get(id: string): CalendarEvent {
    const event = this.eventMap.get(id);
    if (event === undefined) {
      throw new CalendarError('not_found', `no event ${id}`);
    }
    return event;
  }

  has(id: string): boolean {
    return this.eventMap.has(id);
  }

  /** Every event, in the order they were added. */
  events(): CalendarEvent[] {
    return [...this.eventMap.values()];
  }

  /** Changes some of an event's fields; the rest stay. */
  update(id: string, patch: Partial<EventInput>): CalendarEvent {
    const current = this.get(id);
    const fields = checkEvent(
      {
        title: current.title,
        zone: current.zone,
        start: current.start,
        durationMinutes: current.durationMinutes,
        allDay: current.allDay,
        recurrence: current.recurrence,
        location: current.location,
        description: current.description,
        busy: current.busy,
        reminders: current.reminders,
        organizer: current.organizer,
        attendees: current.attendees,
        exdates: current.exdates,
        rdates: current.rdates,
        edits: current.edits,
        ...patch,
      },
      this.defaultZone,
    );
    const attendees = patch.attendees === undefined ? current.attendees : fields.attendees;
    const updated: CalendarEvent = { ...fields, attendees, id, uid: current.uid };
    this.eventMap.set(id, updated);
    this.changed({ kind: 'updated', eventId: id });
    return updated;
  }

  remove(id: string): void {
    this.get(id);
    this.eventMap.delete(id);
    this.changed({ kind: 'removed', eventId: id });
  }

  /**
   * Changes one occurrence, named by the local time the rule gives it in the event's zone. Changes to the same
   * occurrence add up; an occurrence the event does not have is refused.
   */
  editOccurrence(eventId: string, originalStart: LocalDateTime | string, changes: OccurrenceChanges): CalendarEvent {
    const event = this.get(eventId);
    const original = toLocalStart(originalStart);
    if (!hasOccurrence(event, original)) {
      throw new CalendarError('not_found', `${eventId} has no occurrence at ${formatLocal(original)}`);
    }
    const existing = event.edits.find((edit) => sameLocal(edit.originalStart, original));
    const merged: OccurrenceEdit = { ...existing, ...checkChanges(changes), originalStart: original };
    event.edits = [...event.edits.filter((edit) => !sameLocal(edit.originalStart, original)), merged];
    this.changed({ kind: 'updated', eventId });
    return event;
  }

  /** One event's occurrences overlapping `[from, to)`, edits applied and cancelled ones left out. */
  private occurrencesOf(event: CalendarEvent, from: number, to: number): Occurrence[] {
    const out: Occurrence[] = [];
    const seen = new Set<string>();
    const consider = (original: LocalDateTime, start: number) => {
      seen.add(formatLocal(original));
      const edit = event.edits.find((candidate) => sameLocal(candidate.originalStart, original));
      if (edit?.cancelled === true) {
        return;
      }
      const begin = edit?.start === undefined ? start : toInstant(edit.start, event.zone);
      const end = begin + (edit?.durationMinutes ?? event.durationMinutes) * MINUTE_MS;
      if (begin < to && end > from) {
        out.push({
          eventId: event.id,
          title: edit?.title ?? event.title,
          start: begin,
          end,
          allDay: event.allDay,
          originalStart: formatLocal(original),
          edited: edit !== undefined,
        });
      }
    };
    for (const entry of expandEvent(event, to)) {
      consider(entry.original, entry.start);
    }
    // An occurrence the rule puts after the window may have been moved into it.
    for (const edit of event.edits) {
      if (edit.start !== undefined && !seen.has(formatLocal(edit.originalStart)) && hasOccurrence(event, edit.originalStart)) {
        consider(edit.originalStart, toInstant(edit.originalStart, event.zone));
      }
    }
    return out;
  }

  /** Every occurrence of every event that overlaps `[from, to)`, by start, then event id. */
  occurrences(from: number, to: number): Occurrence[] {
    if (!(from < to)) {
      throw new CalendarError('invalid_request', 'a window must end after it starts');
    }
    const out: Occurrence[] = [];
    for (const event of this.eventMap.values()) {
      out.push(...this.occurrencesOf(event, from, to));
    }
    return out.sort(compareOccurrences);
  }

  /** The next `limit` occurrences starting at or after `after`, looking at most `horizonDays` ahead. */
  upcoming(after: number, limit = 10, horizonDays = 366): Occurrence[] {
    return this.occurrences(after, after + horizonDays * 86_400_000)
      .filter((occurrence) => occurrence.start >= after)
      .slice(0, limit);
  }

  get size(): number {
    return this.eventMap.size;
  }
}
