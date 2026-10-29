import type { Inventory } from './inventory.js';
import type { Lot } from './lots.js';
import { compareDates } from '../util/dates.js';

/** Puts every lot with stock that has expired by `today` on hold; returns the lots newly held. */
export function holdExpired(inventory: Inventory, today: string): Lot[] {
  const held: Lot[] = [];
  for (const lot of inventory.lots.all()) {
    if (lot.held || lot.expiry === null || compareDates(lot.expiry, today) > 0) {
      continue;
    }
    if (inventory.stock.list({ sku: lot.sku, lot: lot.code }).length === 0) {
      continue;
    }
    inventory.lots.hold(lot.sku, lot.code, `expired ${lot.expiry}`);
    held.push(lot);
  }
  return held.sort((a, b) => (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : a.code < b.code ? -1 : 1));
}

/** Held lots with their reason and stock, by SKU and lot. */
export function holdReport(inventory: Inventory): { sku: string; lot: string; reason: string; onHand: number }[] {
  return inventory.lots
    .all()
    .filter((lot) => lot.held)
    .map((lot) => ({
      sku: lot.sku,
      lot: lot.code,
      reason: lot.holdReason ?? '',
      onHand: inventory.stock.list({ sku: lot.sku, lot: lot.code }).reduce((total, balance) => total + balance.quantity, 0),
    }))
    .sort((a, b) => (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : a.lot < b.lot ? -1 : 1));
}

/** Moves a held lot's stock out of storage into the warehouse's quarantine location. */
export function quarantineLot(inventory: Inventory, sku: string, lot: string, date: string): number {
  const record = inventory.lots.get(sku, lot);
  if (!record.held) {
    inventory.lots.hold(sku, lot, 'quarantined');
  }
  let moved = 0;
  for (const balance of inventory.stock.list({ sku, lot })) {
    const location = inventory.location(balance.location);
    if (location.kind === 'quarantine') {
      continue;
    }
    const target = inventory.locationsIn(location.warehouse, ['quarantine'])[0];
    if (target === undefined) {
      continue;
    }
    const free = balance.quantity - inventory.reservations.reserved(balance.location, sku, lot);
    if (free > 0) {
      inventory.move({ sku, lot, from: balance.location, to: target.code, quantity: free, date, reference: 'quarantine' });
      moved += free;
    }
  }
  return moved;
}
