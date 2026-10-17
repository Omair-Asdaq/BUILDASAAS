import type { Booking } from './bookings.js';
import { expand } from './recurrence.js';

export interface Occurrence {
  readonly bookingId: string;
  readonly resourceId: string;
  readonly owner: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
}

function byId(a: string, b: string): number {
  return Number(a.slice(a.indexOf('_') + 1)) - Number(b.slice(b.indexOf('_') + 1));
}

/** A booking's occurrences that start before `before`, in order. */
export function occurrencesOf(booking: Booking, before: number): Occurrence[] {
  return expand(booking.start, booking.rule, before).map((start) => ({
    bookingId: booking.id,
    resourceId: booking.resourceId,
    owner: booking.owner,
    title: booking.title,
    start,
    end: start + booking.durationMs,
  }));
}

/** The occurrences of the bookings that overlap [from, to), by start, then by booking. */
export function occurrencesBetween(bookings: readonly Booking[], from: number, to: number): Occurrence[] {
  return bookings
    .flatMap((booking) => occurrencesOf(booking, to))
    .filter((occurrence) => occurrence.end > from)
    .sort((a, b) => a.start - b.start || byId(a.bookingId, b.bookingId));
}
