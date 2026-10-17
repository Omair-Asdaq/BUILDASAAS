import type { Booking } from './bookings.js';
import { expand } from './recurrence.js';

export interface Occurrence {
  readonly bookingId: string;
  readonly resourceId: string;
  readonly owner: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  /** The start the series gives it; differs from `start` only when it was moved. */
  readonly originalStart: number;
}

function byId(a: string, b: string): number {
  return Number(a.slice(a.indexOf('_') + 1)) - Number(b.slice(b.indexOf('_') + 1));
}

function occurrence(booking: Booking, originalStart: number, start: number): Occurrence {
  return {
    bookingId: booking.id,
    resourceId: booking.resourceId,
    owner: booking.owner,
    title: booking.title,
    start,
    end: start + booking.durationMs,
    originalStart,
  };
}

/**
 * A booking's occurrences that start before `before`, in order: the series' own, less those cancelled or
 * moved, plus the moved ones at their new starts (whatever their original starts).
 */
export function occurrencesOf(booking: Booking, before: number): Occurrence[] {
  const skipped = new Set([...booking.cancelledStarts, ...booking.moves.map((move) => move.from)]);
  const scheduled = expand(booking.start, booking.rule, before)
    .filter((start) => !skipped.has(start))
    .map((start) => occurrence(booking, start, start));
  const moved = booking.moves.filter((move) => move.to < before).map((move) => occurrence(booking, move.from, move.to));
  return [...scheduled, ...moved].sort((a, b) => a.start - b.start);
}

/** The occurrences of the bookings that overlap [from, to), by start, then by booking. */
export function occurrencesBetween(bookings: readonly Booking[], from: number, to: number): Occurrence[] {
  return bookings
    .flatMap((booking) => occurrencesOf(booking, to))
    .filter((occurrence) => occurrence.end > from)
    .sort((a, b) => a.start - b.start || byId(a.bookingId, b.bookingId));
}
