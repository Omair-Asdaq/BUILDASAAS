import { formatRange, isValidRange, overlaps } from './ranges.js';
import type { Range } from './ranges.js';

export interface Booking {
  id: string;
  room: string;
  range: Range;
}

export class ConflictError extends Error {
  readonly booking: Booking;
  readonly existing: readonly Booking[];

  constructor(booking: Booking, existing: readonly Booking[]) {
    super(
      `${booking.room} ${formatRange(booking.range)} conflicts with ${existing.map((entry) => entry.id).join(', ')}`,
    );
    this.name = 'ConflictError';
    this.booking = booking;
    this.existing = existing;
  }
}

export class BookingBook {
  private readonly bookings: Booking[] = [];

  book(booking: Booking): void {
    if (!isValidRange(booking.range)) {
      throw new RangeError(`invalid range for ${booking.id}`);
    }
    const existing = this.conflicts(booking.room, booking.range);
    if (existing.length > 0) {
      throw new ConflictError(booking, existing);
    }
    this.bookings.push(booking);
  }

  conflicts(room: string, range: Range): Booking[] {
    return this.bookings.filter((booking) => booking.room === room && overlaps(booking.range, range));
  }

  list(room: string): Booking[] {
    return this.bookings
      .filter((booking) => booking.room === room)
      .sort((left, right) => left.range.start - right.range.start);
  }
}
