import { BookingError } from './errors.js';
import type { Rule } from './recurrence.js';

export type BookingStatus = 'active' | 'cancelled';

/** One occurrence moved: from the start the series gives it to its new start. */
export interface Move {
  readonly from: number;
  readonly to: number;
}

export interface Booking {
  readonly id: string;
  readonly resourceId: string;
  readonly owner: string;
  readonly title: string;
  /** The first occurrence's start. */
  readonly start: number;
  readonly durationMs: number;
  /** How it repeats; absent for a one-off booking. */
  readonly rule?: Rule;
  readonly status: BookingStatus;
  /** The original starts of occurrences cancelled one by one, in time order. */
  readonly cancelledStarts: readonly number[];
  /** Occurrences moved one by one, in order of original start. */
  readonly moves: readonly Move[];
}

export type NewBooking = Omit<Booking, 'id' | 'status' | 'cancelledStarts' | 'moves'>;

export class BookingStore {
  private readonly bookings = new Map<string, Booking>();
  private count = 0;

  add(booking: NewBooking): Booking {
    this.count += 1;
    const stored: Booking = { ...booking, id: `bk_${String(this.count)}`, status: 'active', cancelledStarts: [], moves: [] };
    this.bookings.set(stored.id, stored);
    return stored;
  }

  get(id: string): Booking {
    const booking = this.bookings.get(id);
    if (booking === undefined) {
      throw new BookingError('unknown_booking', `there is no booking '${id}'`);
    }
    return booking;
  }

  update(id: string, change: (booking: Booking) => Booking): Booking {
    const next = change(this.get(id));
    this.bookings.set(id, next);
    return next;
  }

  /** The active bookings on a room, in the order they were made. */
  activeOn(resourceId: string): Booking[] {
    return this.all().filter((booking) => booking.resourceId === resourceId && booking.status === 'active');
  }

  all(): Booking[] {
    return [...this.bookings.values()];
  }
}
