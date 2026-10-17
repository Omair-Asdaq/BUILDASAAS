import { assertQuantity, assertSku } from './catalog.js';
import { InventoryError } from './errors.js';

export type ReservationStatus = 'held' | 'ordered' | 'released' | 'expired';

export interface ReservationLine {
  readonly sku: string;
  readonly quantity: number;
}

export interface Reservation {
  readonly id: string;
  /** One line per SKU, sorted by SKU. */
  readonly lines: readonly ReservationLine[];
  readonly status: ReservationStatus;
  readonly createdAt: number;
  /** From this time on, a held reservation has expired. */
  readonly expiresAt: number;
  /** When it was ordered, released or expired; `null` while it is held. */
  readonly closedAt: number | null;
}

/** Lines merged per SKU and sorted, every quantity checked: what a reservation actually holds. */
export function mergeLines(lines: readonly ReservationLine[]): ReservationLine[] {
  if (lines.length === 0) {
    throw new InventoryError('empty_reservation', 'a reservation needs at least one line');
  }
  const merged = new Map<string, number>();
  for (const line of lines) {
    assertSku(line.sku);
    assertQuantity(line.quantity);
    merged.set(line.sku, (merged.get(line.sku) ?? 0) + line.quantity);
  }
  return [...merged.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([sku, quantity]) => ({ sku, quantity }));
}

/** Reservations by id; ids are `res_1`, `res_2`, ... in the order they are made. */
export class ReservationBook {
  private readonly reservations = new Map<string, Reservation>();
  private counter = 0;

  open(lines: readonly ReservationLine[], at: number, expiresAt: number): Reservation {
    this.counter += 1;
    const reservation: Reservation = {
      id: `res_${String(this.counter)}`,
      lines: mergeLines(lines),
      status: 'held',
      createdAt: at,
      expiresAt,
      closedAt: null,
    };
    this.reservations.set(reservation.id, reservation);
    return reservation;
  }

  get(id: string): Reservation {
    const reservation = this.reservations.get(id);
    if (reservation === undefined) {
      throw new InventoryError('unknown_reservation', `there is no reservation ${id}`);
    }
    return reservation;
  }

  assertHeld(id: string): Reservation {
    const reservation = this.get(id);
    if (reservation.status === 'expired') {
      throw new InventoryError('reservation_expired', `reservation ${id} expired at ${String(reservation.expiresAt)}`);
    }
    if (reservation.status !== 'held') {
      throw new InventoryError('reservation_closed', `reservation ${id} was already ${reservation.status}`);
    }
    return reservation;
  }

  close(id: string, status: 'ordered' | 'released' | 'expired', at: number): Reservation {
    const closed = { ...this.assertHeld(id), status, closedAt: at };
    this.reservations.set(id, closed);
    return closed;
  }

  extend(id: string, expiresAt: number): Reservation {
    const extended = { ...this.assertHeld(id), expiresAt };
    this.reservations.set(id, extended);
    return extended;
  }

  /**
   * Held reservations whose hold has run out by `now`, in the order they expired, then in the order they
   * were made (the map keeps insertion order and the sort is stable).
   */
  due(now: number): Reservation[] {
    return this.held()
      .filter((reservation) => reservation.expiresAt <= now)
      .sort((a, b) => a.expiresAt - b.expiresAt);
  }

  /** Every reservation still holding stock, in the order they were made. */
  held(): Reservation[] {
    return this.all().filter((reservation) => reservation.status === 'held');
  }

  all(): Reservation[] {
    return [...this.reservations.values()];
  }
}
