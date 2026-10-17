import type { Clock } from '../clock.js';
import { CalendarError } from '../errors.js';
import { getZone } from '../tz/zones.js';
import { Calendar } from './calendar.js';
import { Sequence } from './ids.js';
import type { Occurrence } from './occurrence.js';

/** Someone's calendars: work, personal, a shared team calendar. */
export class CalendarSet {
  private readonly calendars = new Map<string, Calendar>();
  private readonly ids = new Sequence('cal');

  constructor(private readonly clock: Clock) {}

  create(name: string, zone: string, id?: string): Calendar {
    getZone(zone);
    const calendarId = id ?? this.ids.next();
    if (this.calendars.has(calendarId)) {
      throw new CalendarError('duplicate', `calendar ${calendarId} already exists`);
    }
    this.ids.saw(calendarId);
    const calendar = new Calendar(calendarId, name, zone, this.clock);
    this.calendars.set(calendarId, calendar);
    return calendar;
  }

  get(id: string): Calendar {
    const calendar = this.calendars.get(id);
    if (calendar === undefined) {
      throw new CalendarError('not_found', `no calendar ${id}`);
    }
    return calendar;
  }

  list(): Calendar[] {
    return [...this.calendars.values()];
  }

  remove(id: string): void {
    this.get(id);
    this.calendars.delete(id);
  }

  /** Occurrences across every calendar, each with its calendar's id. */
  occurrences(from: number, to: number): (Occurrence & { calendarId: string })[] {
    return this.list()
      .flatMap((calendar) => calendar.occurrences(from, to).map((occurrence) => ({ ...occurrence, calendarId: calendar.id })))
      .sort((a, b) => a.start - b.start || a.calendarId.localeCompare(b.calendarId) || a.eventId.localeCompare(b.eventId, 'en', { numeric: true }));
  }
}
