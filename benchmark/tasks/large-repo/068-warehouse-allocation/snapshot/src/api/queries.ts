import { StockError } from '../errors.js';
import type { Inventory } from '../inventory/inventory.js';
import { traceLot } from '../inventory/trace.js';

export type Query =
  | { readonly type: 'balances'; readonly sku?: string; readonly location?: string }
  | { readonly type: 'order'; readonly id: string }
  | { readonly type: 'reservations'; readonly order?: string }
  | { readonly type: 'lot'; readonly sku: string; readonly lot: string }
  | { readonly type: 'movements'; readonly reference: string };

/** Read-only questions about the inventory, answered as plain data. */
export function query(inventory: Inventory, request: Query): unknown {
  switch (request.type) {
    case 'balances':
      return inventory.stock.list({ sku: request.sku, location: request.location }).map((balance) => ({ ...balance, reserved: inventory.reservations.reserved(balance.location, balance.sku, balance.lot) }));
    case 'order': {
      const order = inventory.orders.get(request.id);
      return { ...order, reservations: inventory.reservations.forOrder(order.id) };
    }
    case 'reservations':
      return request.order === undefined ? inventory.reservations.all() : inventory.reservations.forOrder(request.order);
    case 'lot':
      return { ...inventory.lots.get(request.sku, request.lot), trace: traceLot(inventory, request.sku, request.lot) };
    case 'movements':
      return inventory.ledger.forReference(request.reference);
    default:
      throw new StockError('invalid_input', 'unknown query');
  }
}
