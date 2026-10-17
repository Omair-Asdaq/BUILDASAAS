import { Catalog, assertQuantity, type Product } from './catalog.js';
import { MINUTE, systemClock, type Clock } from './clock.js';
import { InventoryError } from './errors.js';
import { EventLog } from './events.js';
import { OrderBook, type Order } from './orders.js';
import { movementsOf, type Movement } from './movements.js';
import { lowStock, stockSummary, type LowStockRow } from './report.js';
import { restockPlan, type RestockLine } from './restock.js';
import { ReservationBook, mergeLines, type Reservation, type ReservationLine } from './reservations.js';
import { StockLevels, type StockLevel } from './stock.js';

export interface InventoryServiceOptions {
  readonly clock?: Clock;
  /** How long a reservation holds its stock: 15 minutes when not given. */
  readonly holdMs?: number;
}

export const DEFAULT_HOLD_MS = 15 * MINUTE;

/**
 * The entry point: every change to stock, reservations and orders goes through here. Every call first
 * expires the reservations whose hold has run out, so nothing is ever counted against an expired one.
 */
export class InventoryService {
  readonly catalog = new Catalog();
  readonly stock = new StockLevels();
  readonly reservations = new ReservationBook();
  readonly orders = new OrderBook();
  readonly events = new EventLog();
  private readonly clock: Clock;
  private readonly holdMs: number;

  constructor(options: InventoryServiceOptions = {}) {
    this.clock = options.clock ?? systemClock;
    this.holdMs = options.holdMs ?? DEFAULT_HOLD_MS;
    if (!Number.isSafeInteger(this.holdMs) || this.holdMs <= 0) {
      throw new RangeError(`holdMs must be a positive whole number of milliseconds, got ${String(this.holdMs)}`);
    }
  }

  addProduct(sku: string, name: string, reorderLevel = 0): Product {
    this.expireDue();
    const product = this.catalog.add(sku, name, reorderLevel);
    this.stock.track(sku);
    return product;
  }

  receive(sku: string, quantity: number): StockLevel {
    this.expireDue();
    this.catalog.get(sku);
    assertQuantity(quantity);
    this.stock.receive(sku, quantity);
    this.events.record({ type: 'received', sku, quantity, at: this.clock.now() });
    return this.stock.level(sku);
  }

  adjust(sku: string, delta: number, reason: string): StockLevel {
    this.expireDue();
    this.catalog.get(sku);
    if (!Number.isSafeInteger(delta) || delta === 0) {
      throw new InventoryError('invalid_quantity', `an adjustment is a non-zero whole number, got ${String(delta)}`);
    }
    this.stock.adjust(sku, delta);
    this.events.record({ type: 'adjusted', sku, delta, reason, at: this.clock.now() });
    return this.stock.level(sku);
  }

  /** Reserves every line or none: a short line refuses the whole reservation. */
  reserve(lines: readonly ReservationLine[]): Reservation {
    this.expireDue();
    const merged = mergeLines(lines);
    for (const line of merged) {
      this.catalog.get(line.sku);
      const available = this.stock.available(line.sku);
      if (available < line.quantity) {
        throw new InventoryError(
          'insufficient_stock',
          `${line.sku}: ${String(line.quantity)} wanted, ${String(available)} available`,
        );
      }
    }
    for (const line of merged) {
      this.stock.hold(line.sku, line.quantity);
    }
    const now = this.clock.now();
    const reservation = this.reservations.open(merged, now, now + this.holdMs);
    this.events.record({ type: 'reserved', reservationId: reservation.id, at: reservation.createdAt });
    return reservation;
  }

  /** A fresh hold for a held reservation, from now. */
  extend(reservationId: string): Reservation {
    this.expireDue();
    return this.reservations.extend(reservationId, this.clock.now() + this.holdMs);
  }

  release(reservationId: string): Reservation {
    this.expireDue();
    const reservation = this.reservations.assertHeld(reservationId);
    for (const line of reservation.lines) {
      this.stock.unhold(line.sku, line.quantity);
    }
    const released = this.reservations.close(reservationId, 'released', this.clock.now());
    this.events.record({ type: 'released', reservationId, at: released.closedAt ?? this.clock.now() });
    return released;
  }

  /** Ships a held reservation: its units leave the warehouse and it becomes an order. */
  placeOrder(reservationId: string): Order {
    this.expireDue();
    const reservation = this.reservations.assertHeld(reservationId);
    const at = this.clock.now();
    for (const line of reservation.lines) {
      this.stock.ship(line.sku, line.quantity);
    }
    const ordered = this.reservations.close(reservationId, 'ordered', at);
    const order = this.orders.place(ordered, at);
    this.events.record({ type: 'ordered', reservationId, orderId: order.id, at });
    return order;
  }

  reservation(reservationId: string): Reservation {
    this.expireDue();
    return this.reservations.get(reservationId);
  }

  available(sku: string): number {
    this.expireDue();
    this.catalog.get(sku);
    return this.stock.available(sku);
  }

  summary(): StockLevel[] {
    this.expireDue();
    return stockSummary(this.catalog, this.stock);
  }

  lowStock(): LowStockRow[] {
    this.expireDue();
    return lowStock(this.catalog, this.stock);
  }

  /** What to order to bring every low product back up; see `restockPlan`. */
  restockPlan(cover = 2): RestockLine[] {
    this.expireDue();
    return restockPlan(this.catalog, this.stock, cover);
  }

  /** The physical movements of one SKU, oldest first. */
  movements(sku: string): Movement[] {
    this.expireDue();
    this.catalog.get(sku);
    return movementsOf(sku, this.events.all(), (orderId) => this.orders.get(orderId).lines);
  }

  /** Gives back the stock of every reservation whose hold has run out, recording each at its expiry. */
  private expireDue(): void {
    for (const reservation of this.reservations.due(this.clock.now())) {
      for (const line of reservation.lines) {
        this.stock.unhold(line.sku, line.quantity);
      }
      this.reservations.close(reservation.id, 'expired', reservation.expiresAt);
      this.events.record({ type: 'expired', reservationId: reservation.id, at: reservation.expiresAt });
    }
  }
}
