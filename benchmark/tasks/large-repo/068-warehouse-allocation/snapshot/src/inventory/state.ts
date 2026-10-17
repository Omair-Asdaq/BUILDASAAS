import { StockError } from '../errors.js';
import type { Reservation } from '../allocation/reservations.js';
import type { Location } from '../model/location.js';
import type { Customer, Warehouse } from '../model/parties.js';
import type { Sku } from '../model/sku.js';
import type { Order } from '../orders/order.js';
import { Inventory } from './inventory.js';
import type { Movement } from './ledger.js';
import type { Lot } from './lots.js';

export interface StateDocument {
  readonly version: 1;
  readonly skus: readonly Sku[];
  readonly warehouses: readonly Warehouse[];
  readonly locations: readonly Location[];
  readonly customers: readonly Customer[];
  readonly lots: readonly Lot[];
  readonly movements: readonly Movement[];
  readonly orders: readonly Order[];
  readonly reservations: readonly Reservation[];
  readonly replenishment: readonly [string, { sku: string; min: number; max: number }][];
}

/** Everything as plain data. */
export function exportState(inventory: Inventory): StateDocument {
  return JSON.parse(
    JSON.stringify({
      version: 1,
      skus: [...inventory.skus.values()],
      warehouses: [...inventory.warehouses.values()],
      locations: [...inventory.locations.values()],
      customers: [...inventory.customers.values()],
      lots: inventory.lots.all(),
      movements: inventory.ledger.all(),
      orders: inventory.orders.all(),
      reservations: inventory.reservations.all(),
      replenishment: [...inventory.replenishment],
    }),
  ) as StateDocument;
}

/** An inventory rebuilt from exported data: movements replayed, reservations renumbered in order. */
export function importState(document: StateDocument): Inventory {
  if (document.version !== 1) {
    throw new StockError('invalid_input', `state version ${String(document.version)} is not supported`);
  }
  const inventory = new Inventory();
  for (const sku of document.skus) {
    inventory.addSku(sku);
  }
  for (const warehouse of document.warehouses) {
    inventory.addWarehouse(warehouse);
  }
  for (const location of document.locations) {
    inventory.addLocation(location).blocked = location.blocked;
  }
  for (const customer of document.customers) {
    inventory.addCustomer(customer);
  }
  for (const lot of document.lots) {
    const registered = inventory.lots.register({ sku: lot.sku, code: lot.code, expiry: lot.expiry, receivedAt: lot.receivedAt, unitCost: lot.unitCost });
    registered.held = lot.held;
    registered.holdReason = lot.holdReason;
  }
  for (const movement of document.movements) {
    const { id: _id, ...rest } = movement;
    inventory.stock.apply(inventory.ledger.record(rest));
  }
  for (const order of document.orders) {
    inventory.orders.add({ ...order, picked: order.picked.map((stock) => ({ ...stock })), shipped: order.shipped.map((entry) => ({ ...entry })) });
  }
  for (const reservation of document.reservations) {
    const { id: _id, ...rest } = reservation;
    inventory.reservations.add(rest);
  }
  for (const [location, level] of document.replenishment) {
    inventory.replenishment.set(location, { ...level });
  }
  return inventory;
}
