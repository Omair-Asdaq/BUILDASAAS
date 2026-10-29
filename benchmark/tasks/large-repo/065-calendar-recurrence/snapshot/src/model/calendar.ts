import type { Clock } from '../clock.js';
import { CalendarError } from '../errors.js';
import { MINUTE_MS } from '../time/civil.js';
import { checkEvent } from './event.js';
import type { CalendarEvent, EventInput } from './event.js';
import { occurrenceStarts } from './expand.js';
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

  /** Every occurrence of every event that overlaps `[from, to)`, by start, then event id. */
  occurrences(from: number, to: number): Occurrence[] {
    if (!(from < to)) {
      throw new CalendarError('invalid_request', 'a window must end after it starts');
    }
    const out: Occurrence[] = [];
    for (const event of this.eventMap.values()) {
      for (const start of occurrenceStarts(event, from, to)) {
        out.push({ eventId: event.id, title: event.title, start, end: start + event.durationMinutes * MINUTE_MS, allDay: event.allDay });
      }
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
