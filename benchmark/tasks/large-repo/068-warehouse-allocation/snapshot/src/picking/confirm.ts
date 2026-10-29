import { StockError } from '../errors.js';
import { orderStatus } from '../allocation/allocate.js';
import type { Inventory } from '../inventory/inventory.js';
import type { Movement } from '../inventory/ledger.js';
import type { Location } from '../model/location.js';
import { checkDate } from '../util/dates.js';

/** The warehouse's first staging location in walk order, where picks go. */
export function stagingFor(inventory: Inventory, warehouse: string): Location {
  const staging = inventory.locationsIn(warehouse, ['staging'])[0];
  if (staging === undefined) {
    throw new StockError('invalid_state', `warehouse ${warehouse} has no staging location`);
  }
  return staging;
}

export interface PickConfirmation {
  /** The stock moved to staging, if any was picked. */
  readonly movement: Movement | null;
  /** Eaches the picker could not find. */
  readonly short: number;
  /** The adjustment recording what was not there. */
  readonly adjustment: Movement | null;
}

/**
 * Confirms a pick task: the picked eaches move from the location to staging for the order; eaches the
 * picker did not find are written off the location (as far as the books still had them there).
 */
export function confirmPick(inventory: Inventory, reservationId: number, picked: number, date: string): PickConfirmation {
  const reservation = inventory.reservations.get(reservationId);
  if (!Number.isInteger(picked) || picked < 0 || picked > reservation.quantity) {
    throw new StockError('invalid_quantity', `pick 0 to ${reservation.quantity} eaches, not ${picked}`);
  }
  checkDate(date);
  const order = inventory.orders.get(reservation.order);
  inventory.reservations.remove(reservation.id);
  let movement: Movement | null = null;
  if (picked > 0) {
    const staging = stagingFor(inventory, reservation.warehouse);
    movement = inventory.ledger.record({ kind: 'pick', sku: reservation.sku, lot: reservation.lot, from: reservation.location, to: staging.code, quantity: picked, date, reference: order.id, reason: null });
    inventory.stock.apply(movement);
    const existing = order.picked.find((stock) => stock.line === reservation.line && stock.lot === reservation.lot && stock.location === staging.code);
    if (existing === undefined) {
      order.picked.push({ line: reservation.line, sku: reservation.sku, lot: reservation.lot, location: staging.code, quantity: picked });
    } else {
      existing.quantity += picked;
    }
  }
  const short = reservation.quantity - picked;
  let adjustment: Movement | null = null;
  const missing = Math.min(short, inventory.onHand(reservation.location, reservation.sku, reservation.lot));
  if (missing > 0) {
    adjustment = inventory.adjust({ sku: reservation.sku, lot: reservation.lot, location: reservation.location, delta: -missing, date, reason: 'short pick' }).movement;
  }
  order.status = orderStatus(inventory, order);
  return { movement, short, adjustment };
}
