import type { Booking } from './bookings.js';
import { occurrencesOf, type Occurrence } from './occurrences.js';
import { overlaps, type Span } from './time.js';

/** The occurrences of `existing` that overlap any of `candidates`, by start. */
export function findConflicts(candidates: readonly Span[], existing: readonly Booking[]): Occurrence[] {
  if (candidates.length === 0) {
    return [];
  }
  const horizon = Math.max(...candidates.map((span) => span.end));
  return existing
    .flatMap((booking) => occurrencesOf(booking, horizon))
    .filter((occurrence) => candidates.some((span) => overlaps(span, occurrence)))
    .sort((a, b) => a.start - b.start);
}
