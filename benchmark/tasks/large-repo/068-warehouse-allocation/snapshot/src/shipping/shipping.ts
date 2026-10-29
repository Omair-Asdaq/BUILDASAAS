import { StockError } from '../errors.js';
import { orderStatus } from '../allocation/allocate.js';
import type { Inventory } from '../inventory/inventory.js';
import type { Movement } from '../inventory/ledger.js';
import { checkDate } from '../util/dates.js';
import { cartonize } from './packing.js';
import type { Carton } from './packing.js';

export interface Shipment {
  readonly order: string;
  readonly date: string;
  readonly movements: readonly Movement[];
  readonly cartons: readonly Carton[];
}

/**
 * Ships what has been picked for an order. A ship-complete order ships only once everything is picked;
 * any other order ships what is picked and stays open for the rest.
 */
export function shipOrder(inventory: Inventory, orderId: string, date: string, options: { maxCartonGrams?: number } = {}): Shipment {
  const order = inventory.orders.get(orderId);
  checkDate(date);
  if (order.picked.length === 0) {
    throw new StockError('invalid_state', `nothing has been picked for ${order.id}`);
  }
  if (order.shipComplete && order.status !== 'picked') {
    throw new StockError('invalid_state', `${order.id} ships complete and is not fully picked`);
  }
  const movements = order.picked.map((stock) => {
    const movement = inventory.ledger.record({ kind: 'ship', sku: stock.sku, lot: stock.lot, from: stock.location, to: null, quantity: stock.quantity, date, reference: order.id, reason: null });
    inventory.stock.apply(movement);
    return movement;
  });
  const cartons = cartonize(
    inventory,
    order.picked.map((stock) => ({ sku: stock.sku, quantity: stock.quantity })),
    options.maxCartonGrams,
  );
  for (const stock of order.picked) {
    order.shipped.push({ line: stock.line, quantity: stock.quantity });
  }
  order.picked.length = 0;
  order.status = orderStatus(inventory, order);
  return { order: order.id, date, movements, cartons };
}
