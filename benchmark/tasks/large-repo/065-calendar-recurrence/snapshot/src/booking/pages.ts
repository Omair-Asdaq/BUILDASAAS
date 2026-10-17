import type { Clock } from '../clock.js';
import { CalendarError } from '../errors.js';
import type { Calendar } from '../model/calendar.js';
import type { CalendarEvent } from '../model/event.js';
import { availableSlots } from '../schedule/availability.js';
import type { WorkingHours } from '../schedule/availability.js';
import type { Interval } from '../schedule/intervals.js';
import { DAY_MS, MINUTE_MS } from '../time/civil.js';
import { dateOf } from '../time/local.js';
import { toLocal } from '../tz/convert.js';

/** A page where others book time: its length, the gaps kept around bookings, and limits. */
export interface BookingPage {
  readonly id: string;
  readonly title: string;
  readonly durationMinutes: number;
  /** Time kept free before and after every busy occurrence. */
  readonly bufferMinutes: number;
  /** How soon a booking may start, from now. */
  readonly minimumNoticeMinutes: number;
  /** How far ahead bookings may be made. */
  readonly horizonDays: number;
  readonly maxPerDay: number | null;
  readonly hours: WorkingHours;
}

export class BookingPages {
  private readonly pages = new Map<string, BookingPage>();

  constructor(
    private readonly calendar: Calendar,
    private readonly clock: Clock,
  ) {}

  create(page: BookingPage): BookingPage {
    if (this.pages.has(page.id)) {
      throw new CalendarError('duplicate', `booking page ${page.id} already exists`);
    }
    if (page.durationMinutes <= 0 || page.bufferMinutes < 0 || page.horizonDays <= 0) {
      throw new CalendarError('invalid_request', 'a booking page needs a positive duration and horizon');
    }
    this.pages.set(page.id, page);
    return page;
  }

  get(id: string): BookingPage {
    const page = this.pages.get(id);
    if (page === undefined) {
      throw new CalendarError('not_found', `no booking page ${id}`);
    }
    return page;
  }

  /** The slots open on a page now: free (with buffers), in working hours, with notice, within the horizon, under the daily limit. */
  openSlots(id: string): Interval[] {
    const page = this.get(id);
    const now = this.clock.now();
    const from = now + page.minimumNoticeMinutes * MINUTE_MS;
    const to = now + page.horizonDays * DAY_MS;
    const buffer = page.bufferMinutes * MINUTE_MS;
    const busy = this.calendar.occurrences(from - buffer - DAY_MS, to + buffer + DAY_MS).filter((occurrence) => this.calendar.get(occurrence.eventId).busy);
    const slots = availableSlots([], { from, to, durationMinutes: page.durationMinutes, stepMinutes: 15, hours: page.hours }).filter(
      (slot) => !busy.some((occurrence) => slot.start < occurrence.end + buffer && slot.end > occurrence.start - buffer),
    );
    if (page.maxPerDay === null) {
      return slots;
    }
    const booked = new Map<string, number>();
    for (const occurrence of busy) {
      if (this.calendar.get(occurrence.eventId).description.startsWith(`Booked via ${page.id}`)) {
        const day = JSON.stringify(dateOf(toLocal(occurrence.start, page.hours.zone)));
        booked.set(day, (booked.get(day) ?? 0) + 1);
      }
    }
    return slots.filter((slot) => (booked.get(JSON.stringify(dateOf(toLocal(slot.start, page.hours.zone)))) ?? 0) < (page.maxPerDay ?? Infinity));
  }

  /** Books a slot: it must still be open. The booking becomes an event in the owner's calendar. */
  book(id: string, start: number, guest: { name: string; email: string }): CalendarEvent {
    const page = this.get(id);
    if (!this.openSlots(id).some((slot) => slot.start === start)) {
      throw new CalendarError('invalid_request', 'that slot is no longer open');
    }
    return this.calendar.add({
      title: `${page.title}: ${guest.name}`,
      zone: page.hours.zone,
      start: toLocal(start, page.hours.zone),
      durationMinutes: page.durationMinutes,
      description: `Booked via ${page.id} by ${guest.email}`,
      attendees: [guest.email],
    });
  }
}
