import { StockError } from '../errors.js';
import type { Inventory } from '../inventory/inventory.js';
import type { Movement } from '../inventory/ledger.js';
import { compareDates } from '../util/dates.js';

export interface Kit {
  readonly sku: string;
  readonly components: readonly { readonly sku: string; readonly quantity: number }[];
}

const kits = new WeakMap<Inventory, Map<string, Kit>>();

function registry(inventory: Inventory): Map<string, Kit> {
  let map = kits.get(inventory);
  if (map === undefined) {
    map = new Map();
    kits.set(inventory, map);
  }
  return map;
}

export function defineKit(inventory: Inventory, kit: Kit): Kit {
  inventory.sku(kit.sku);
  if (kit.components.length === 0) {
    throw new StockError('invalid_input', `kit ${kit.sku} has no components`);
  }
  for (const component of kit.components) {
    inventory.sku(component.sku);
    if (component.sku === kit.sku) {
      throw new StockError('invalid_input', `kit ${kit.sku} cannot contain itself`);
    }
    if (!Number.isInteger(component.quantity) || component.quantity <= 0) {
      throw new StockError('invalid_quantity', `kit ${kit.sku}: component quantities are positive whole numbers`);
    }
  }
  registry(inventory).set(kit.sku, kit);
  return kit;
}

function kitFor(inventory: Inventory, sku: string): Kit {
  const kit = registry(inventory).get(sku);
  if (kit === undefined) {
    throw new StockError('invalid_input', `${sku} is not a kit`);
  }
  return kit;
}

function freeStock(inventory: Inventory, sku: string, warehouse: string): { location: string; lot: string; free: number; receivedAt: string }[] {
  return inventory
    .locationsIn(warehouse)
    .flatMap((location) => inventory.stock.list({ sku, location: location.code }))
    .map((balance) => ({ location: balance.location, lot: balance.lot, free: inventory.available(balance.location, sku, balance.lot), receivedAt: inventory.lots.get(sku, balance.lot).receivedAt }))
    .filter((entry) => entry.free > 0)
    .sort((a, b) => compareDates(a.receivedAt, b.receivedAt) || (a.lot < b.lot ? -1 : 1));
}

/** How many kits the free components in a warehouse make. */
export function buildableKits(inventory: Inventory, sku: string, warehouse: string): number {
  const kit = kitFor(inventory, sku);
  return Math.min(
    ...kit.components.map((component) => Math.floor(freeStock(inventory, component.sku, warehouse).reduce((total, entry) => total + entry.free, 0) / component.quantity)),
  );
}

/** Builds kits: components are consumed oldest first, the kits are received as a new lot at `location`. */
export function buildKits(inventory: Inventory, sku: string, quantity: number, location: string, date: string): Movement[] {
  const kit = kitFor(inventory, sku);
  const warehouse = inventory.location(location).warehouse;
  if (buildableKits(inventory, sku, warehouse) < quantity) {
    throw new StockError('insufficient_stock', `${warehouse} has components for ${buildableKits(inventory, sku, warehouse)} of ${sku}, not ${quantity}`);
  }
  const movements: Movement[] = [];
  for (const component of kit.components) {
    let needed = component.quantity * quantity;
    for (const entry of freeStock(inventory, component.sku, warehouse)) {
      const take = Math.min(needed, entry.free);
      if (take > 0) {
        movements.push(inventory.adjust({ sku: component.sku, lot: entry.lot, location: entry.location, delta: -take, date, reason: `kit build ${sku}` }).movement);
        needed -= take;
      }
    }
  }
  movements.push(inventory.receive({ location, sku, quantity, date, reference: `kit:${sku}` }));
  return movements;
}
