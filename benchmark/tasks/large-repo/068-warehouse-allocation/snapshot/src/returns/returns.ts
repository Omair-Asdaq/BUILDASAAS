import { StockError } from '../errors.js';
import { shippedForLine } from '../allocation/allocate.js';
import type { Inventory } from '../inventory/inventory.js';
import type { Movement } from '../inventory/ledger.js';
import { checkDate } from '../util/dates.js';

export type ReturnCondition = 'good' | 'damaged' | 'expired';

export interface ReturnInput {
  order: string;
  sku: string;
  lot: string;
  quantity: number;
  condition: ReturnCondition;
  date: string;
  /** Where good stock goes; the warehouse's first dock when not given. */
  location?: string;
}

/** Eaches of a SKU an order has shipped, less what has come back. */
export function returnable(inventory: Inventory, orderId: string, sku: string): number {
  const order = inventory.orders.get(orderId);
  const shipped = order.lines.filter((line) => line.sku === sku).reduce((total, line) => total + shippedForLine(order, line.line), 0);
  const back = inventory.ledger
    .forReference(`return:${order.id}`)
    .filter((movement) => movement.sku === sku)
    .reduce((total, movement) => total + movement.quantity, 0);
  return shipped - back;
}

/** Takes stock back from a customer: good stock to the dock (or a given location), the rest to quarantine. */
export function receiveReturn(inventory: Inventory, input: ReturnInput): Movement {
  const order = inventory.orders.get(input.order);
  inventory.lots.get(input.sku, input.lot);
  if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
    throw new StockError('invalid_quantity', 'return a positive whole number of eaches');
  }
  if (input.quantity > returnable(inventory, order.id, input.sku)) {
    throw new StockError('invalid_quantity', `${order.id} has not shipped ${input.quantity} more of ${input.sku} to return`);
  }
  let location: string;
  if (input.condition === 'good') {
    location = input.location ?? inventory.locationsIn(order.warehouse, ['dock'])[0]?.code ?? '';
  } else {
    location = inventory.locationsIn(order.warehouse, ['quarantine'])[0]?.code ?? '';
  }
  if (location === '') {
    throw new StockError('invalid_state', `warehouse ${order.warehouse} has nowhere to take ${input.condition} returns`);
  }
  inventory.location(location);
  const movement = inventory.ledger.record({ kind: 'return', sku: input.sku, lot: input.lot, from: null, to: location, quantity: input.quantity, date: checkDate(input.date), reference: `return:${order.id}`, reason: input.condition });
  inventory.stock.apply(movement);
  return movement;
}
