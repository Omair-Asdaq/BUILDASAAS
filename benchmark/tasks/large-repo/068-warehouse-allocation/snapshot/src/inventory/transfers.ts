import { StockError } from '../errors.js';
import type { Inventory } from './inventory.js';
import type { Movement } from './ledger.js';
import { compareDates } from '../util/dates.js';

export interface Transfer {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly lines: readonly { readonly sku: string; readonly quantity: number }[];
  status: 'open' | 'in-transit' | 'received';
  readonly shipped: { sku: string; lot: string; quantity: number }[];
}

const transfers = new WeakMap<Inventory, Map<string, Transfer>>();

function registry(inventory: Inventory): Map<string, Transfer> {
  let map = transfers.get(inventory);
  if (map === undefined) {
    map = new Map();
    transfers.set(inventory, map);
  }
  return map;
}

export function createTransfer(inventory: Inventory, input: { id: string; from: string; to: string; lines: { sku: string; quantity: number }[] }): Transfer {
  inventory.warehouse(input.from);
  inventory.warehouse(input.to);
  if (input.from === input.to) {
    throw new StockError('invalid_input', 'a transfer goes between two warehouses');
  }
  if (registry(inventory).has(input.id)) {
    throw new StockError('duplicate', `transfer ${input.id} exists`);
  }
  for (const line of input.lines) {
    inventory.sku(line.sku);
  }
  const transfer: Transfer = { id: input.id, from: input.from, to: input.to, lines: input.lines.map((line) => ({ ...line })), status: 'open', shipped: [] };
  registry(inventory).set(transfer.id, transfer);
  return transfer;
}

export function getTransfer(inventory: Inventory, id: string): Transfer {
  return registry(inventory).get(id) ?? (() => { throw new StockError('invalid_input', `no transfer ${id}`); })();
}

/** Ships a transfer: free stock from the sending warehouse's pickable locations, oldest lots first. */
export function shipTransfer(inventory: Inventory, id: string, date: string): Movement[] {
  const transfer = getTransfer(inventory, id);
  if (transfer.status !== 'open') {
    throw new StockError('invalid_state', `transfer ${id} is ${transfer.status}`);
  }
  const movements: Movement[] = [];
  const plan: { location: string; sku: string; lot: string; quantity: number }[] = [];
  for (const line of transfer.lines) {
    let needed = line.quantity;
    const sources = inventory
      .locationsIn(transfer.from, ['pick-face', 'reserve', 'bulk'])
      .flatMap((location) => inventory.stock.list({ sku: line.sku, location: location.code }))
      .sort((a, b) => compareDates(inventory.lots.get(line.sku, a.lot).receivedAt, inventory.lots.get(line.sku, b.lot).receivedAt) || (a.lot < b.lot ? -1 : a.lot > b.lot ? 1 : 0));
    for (const balance of sources) {
      const take = Math.min(needed, inventory.available(balance.location, line.sku, balance.lot));
      if (take > 0) {
        plan.push({ location: balance.location, sku: line.sku, lot: balance.lot, quantity: take });
        needed -= take;
      }
    }
    if (needed > 0) {
      throw new StockError('insufficient_stock', `${transfer.from} cannot spare ${line.quantity} of ${line.sku} for transfer ${id}`);
    }
  }
  for (const step of plan) {
    const movement = inventory.ledger.record({ kind: 'ship', sku: step.sku, lot: step.lot, from: step.location, to: null, quantity: step.quantity, date, reference: `transfer:${id}`, reason: null });
    inventory.stock.apply(movement);
    movements.push(movement);
    transfer.shipped.push({ sku: step.sku, lot: step.lot, quantity: step.quantity });
  }
  transfer.status = 'in-transit';
  return movements;
}

/** Receives a transfer in full at a location of the receiving warehouse, lots kept. */
export function receiveTransfer(inventory: Inventory, id: string, location: string, date: string): Movement[] {
  const transfer = getTransfer(inventory, id);
  if (transfer.status !== 'in-transit') {
    throw new StockError('invalid_state', `transfer ${id} is ${transfer.status}`);
  }
  if (inventory.location(location).warehouse !== transfer.to) {
    throw new StockError('invalid_input', `${location} is not in ${transfer.to}`);
  }
  const movements = transfer.shipped.map((entry) => {
    const lot = inventory.lots.get(entry.sku, entry.lot);
    return inventory.receive({ location, sku: entry.sku, quantity: entry.quantity, lot: entry.lot, expiry: lot.expiry ?? undefined, date, reference: `transfer:${id}`, unitCost: lot.unitCost });
  });
  transfer.status = 'received';
  return movements;
}

/** Stock shipped on transfers not yet received, per SKU. */
export function inTransit(inventory: Inventory): Map<string, number> {
  const out = new Map<string, number>();
  for (const transfer of registry(inventory).values()) {
    if (transfer.status === 'in-transit') {
      for (const entry of transfer.shipped) {
        out.set(entry.sku, (out.get(entry.sku) ?? 0) + entry.quantity);
      }
    }
  }
  return out;
}
