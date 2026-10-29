import { StockError } from '../errors.js';

/** Stock set aside for an order line: a quantity of one lot at one location. */
export interface Reservation {
  readonly id: number;
  readonly order: string;
  readonly line: number;
  readonly warehouse: string;
  readonly location: string;
  readonly sku: string;
  readonly lot: string;
  readonly quantity: number;
}

export class Reservations {
  private readonly items = new Map<number, Reservation>();
  private counter = 0;

  add(input: Omit<Reservation, 'id'>): Reservation {
    if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
      throw new StockError('invalid_quantity', `a reservation holds a positive whole number of eaches, not ${input.quantity}`);
    }
    this.counter += 1;
    const reservation: Reservation = { ...input, id: this.counter };
    this.items.set(reservation.id, reservation);
    return reservation;
  }

  get(id: number): Reservation {
    const reservation = this.items.get(id);
    if (reservation === undefined) {
      throw new StockError('unknown_reservation', `no reservation ${id}`);
    }
    return reservation;
  }

  remove(id: number): Reservation {
    const reservation = this.get(id);
    this.items.delete(id);
    return reservation;
  }

  /** Takes `quantity` off a reservation (removing it when nothing is left); returns what is left of it, or null. */
  reduce(id: number, quantity: number): Reservation | null {
    const reservation = this.get(id);
    if (quantity >= reservation.quantity) {
      this.items.delete(id);
      return null;
    }
    const rest = { ...reservation, quantity: reservation.quantity - quantity };
    this.items.set(id, rest);
    return rest;
  }

  all(): Reservation[] {
    return [...this.items.values()].sort((a, b) => a.id - b.id);
  }

  forOrder(order: string): Reservation[] {
    return this.all().filter((reservation) => reservation.order === order);
  }

  forLine(order: string, line: number): Reservation[] {
    return this.forOrder(order).filter((reservation) => reservation.line === line);
  }

  onBalance(location: string, sku: string, lot: string): Reservation[] {
    return this.all().filter((reservation) => reservation.location === location && reservation.sku === sku && reservation.lot === lot);
  }

  reserved(location: string, sku: string, lot: string): number {
    return this.onBalance(location, sku, lot).reduce((total, reservation) => total + reservation.quantity, 0);
  }

  reservedForSku(sku: string, warehouse?: string): number {
    return this.all()
      .filter((reservation) => reservation.sku === sku && (warehouse === undefined || reservation.warehouse === warehouse))
      .reduce((total, reservation) => total + reservation.quantity, 0);
  }

  /** Releases every reservation of an order; returns them. */
  releaseOrder(order: string): Reservation[] {
    const released = this.forOrder(order);
    for (const reservation of released) {
      this.items.delete(reservation.id);
    }
    return released;
  }
}
