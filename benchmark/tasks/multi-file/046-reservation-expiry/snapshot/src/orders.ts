import { InventoryError } from './errors.js';
import type { Reservation, ReservationLine } from './reservations.js';

export interface Order {
  readonly id: string;
  readonly reservationId: string;
  readonly lines: readonly ReservationLine[];
  readonly placedAt: number;
}

/** Orders by id; ids are `ord_1`, `ord_2`, ... in the order they are placed. */
export class OrderBook {
  private readonly orders = new Map<string, Order>();
  private counter = 0;

  place(reservation: Reservation, at: number): Order {
    this.counter += 1;
    const order = {
      id: `ord_${String(this.counter)}`,
      reservationId: reservation.id,
      lines: reservation.lines.map((line) => ({ ...line })),
      placedAt: at,
    };
    this.orders.set(order.id, order);
    return order;
  }

  get(id: string): Order {
    const order = this.orders.get(id);
    if (order === undefined) {
      throw new InventoryError('unknown_order', `there is no order ${id}`);
    }
    return order;
  }

  all(): Order[] {
    return [...this.orders.values()];
  }

  /** Units sold per SKU across every order, sorted by SKU. */
  unitsSold(): { sku: string; quantity: number }[] {
    const sold = new Map<string, number>();
    for (const order of this.orders.values()) {
      for (const line of order.lines) {
        sold.set(line.sku, (sold.get(line.sku) ?? 0) + line.quantity);
      }
    }
    return [...sold.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([sku, quantity]) => ({ sku, quantity }));
  }
}
