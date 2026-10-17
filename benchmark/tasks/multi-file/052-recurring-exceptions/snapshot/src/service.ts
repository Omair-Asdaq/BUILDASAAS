import { BookingStore, type Booking } from './bookings.js';
import { freeSlots, renderAgenda, utilisation } from './calendar.js';
import { systemClock, type Clock } from './clock.js';
import { findConflicts } from './conflicts.js';
import { BookingError } from './errors.js';
import { toIcs } from './ics.js';
import { Outbox, describeBooking } from './notifications.js';
import { occurrencesBetween, type Occurrence } from './occurrences.js';
import { expand, validateRule, type Rule } from './recurrence.js';
import { ResourceDirectory, withinHours, type Resource } from './resources.js';
import { DAY, MINUTE, formatTime, startOfDay, type Span } from './time.js';

export interface BookingRequest {
  readonly resourceId: string;
  readonly owner: string;
  readonly title: string;
  readonly start: number;
  readonly durationMinutes: number;
  readonly rule?: Rule;
}

/** The entry point: rooms, bookings and what they look like. */
export class BookingService {
  readonly resources = new ResourceDirectory();
  readonly outbox = new Outbox();
  private readonly store = new BookingStore();
  private readonly clock: Clock;

  constructor(options: { clock?: Clock } = {}) {
    this.clock = options.clock ?? systemClock;
  }

  addResource(name: string, capacity: number, opens?: string, closes?: string): Resource {
    return this.resources.add(name, capacity, opens, closes);
  }

  /** Books a room once or as a series; every occurrence must be within opening hours and free. */
  book(request: BookingRequest): Booking {
    const resource = this.resources.get(request.resourceId);
    const { durationMinutes } = request;
    if (!Number.isSafeInteger(durationMinutes) || durationMinutes < 15 || durationMinutes > 8 * 60) {
      throw new BookingError('invalid_time', 'a booking lasts a whole number of minutes from 15 to 480');
    }
    if (request.start <= this.clock.now()) {
      throw new BookingError('in_the_past', `${formatTime(request.start)} has passed`);
    }
    if (request.rule !== undefined) {
      validateRule(request.rule, request.start);
    }
    const durationMs = durationMinutes * MINUTE;
    const spans = expand(request.start, request.rule, Number.POSITIVE_INFINITY).map((start) => ({
      start,
      end: start + durationMs,
    }));
    const outside = spans.find((span) => !withinHours(resource, span));
    if (outside !== undefined) {
      throw new BookingError('outside_hours', `${formatTime(outside.start)} is outside ${resource.name}'s hours`);
    }
    const [conflict] = findConflicts(spans, this.store.activeOn(resource.id));
    if (conflict !== undefined) {
      throw new BookingError('conflict', `${resource.name} is taken at ${formatTime(conflict.start)} by ${conflict.title}`);
    }
    const booking = this.store.add({
      resourceId: resource.id,
      owner: request.owner,
      title: request.title,
      start: request.start,
      durationMs,
      rule: request.rule,
    });
    this.outbox.send({ to: booking.owner, kind: 'booked', text: `Booked ${describeBooking(booking, resource)}` });
    return booking;
  }

  /** Cancels a booking: every occurrence of it. */
  cancel(bookingId: string): Booking {
    const booking = this.store.get(bookingId);
    if (booking.status === 'cancelled') {
      throw new BookingError('already_cancelled', `booking ${bookingId} is already cancelled`);
    }
    const cancelled = this.store.update(bookingId, (current) => ({ ...current, status: 'cancelled' }));
    const resource = this.resources.get(booking.resourceId);
    this.outbox.send({ to: booking.owner, kind: 'cancelled', text: `Cancelled ${describeBooking(cancelled, resource)}` });
    return cancelled;
  }

  booking(bookingId: string): Booking {
    return this.store.get(bookingId);
  }

  /** The occurrences on a room that overlap [from, to), in time order. */
  agenda(resourceId: string, from: number, to: number): Occurrence[] {
    this.resources.get(resourceId);
    return occurrencesBetween(this.store.activeOn(resourceId), from, to);
  }

  renderAgenda(resourceId: string, from: number, to: number): string {
    return renderAgenda(this.agenda(resourceId, from, to));
  }

  /** The free spans of at least `minMinutes` on the day of `day`. */
  freeSlots(resourceId: string, day: number, minMinutes: number): Span[] {
    const from = startOfDay(day);
    return freeSlots(this.resources.get(resourceId), this.agenda(resourceId, from, from + DAY), day, minMinutes * MINUTE);
  }

  /** How full a room is between two midnights, as a whole percentage. */
  utilisation(resourceId: string, from: number, to: number): number {
    return utilisation(this.resources.get(resourceId), this.agenda(resourceId, from, to), from, to);
  }

  /** A booking as an iCalendar file. */
  ics(bookingId: string): string {
    const booking = this.store.get(bookingId);
    return toIcs(booking, this.resources.get(booking.resourceId));
  }
}
