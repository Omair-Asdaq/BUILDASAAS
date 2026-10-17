import { StockError } from '../errors.js';
import type { Inventory } from '../inventory/inventory.js';
import type { Movement } from '../inventory/ledger.js';

export interface PutawayPlan {
  readonly suggestions: readonly { readonly location: string; readonly quantity: number }[];
  /** Eaches no location had room for. */
  readonly unplaced: number;
}

/**
 * Where to store incoming stock in a warehouse: reserve and bulk locations already holding the SKU (and
 * nothing else) first, then empty ones, each in walk order, filled up to capacity.
 */
export function suggestPutaway(inventory: Inventory, warehouse: string, sku: string, quantity: number): PutawayPlan {
  inventory.sku(sku);
  const candidates = inventory.locationsIn(warehouse, ['reserve', 'bulk']).filter((location) => !location.blocked);
  const holding = candidates.filter((location) => {
    const balances = inventory.stock.list({ location: location.code });
    return balances.length > 0 && balances.every((balance) => balance.sku === sku);
  });
  const empty = candidates.filter((location) => inventory.stock.atLocation(location.code) === 0);
  const suggestions: { location: string; quantity: number }[] = [];
  let left = quantity;
  for (const location of [...holding, ...empty]) {
    if (left <= 0) {
      break;
    }
    const room = location.capacity === 0 ? left : location.capacity - inventory.stock.atLocation(location.code);
    const take = Math.min(room, left);
    if (take > 0) {
      suggestions.push({ location: location.code, quantity: take });
      left -= take;
    }
  }
  return { suggestions, unplaced: left };
}

/** Moves stock from a dock (or any location) into storage, as `suggestPutaway` says. */
export function putAway(inventory: Inventory, from: string, sku: string, lot: string, quantity: number, date: string): Movement[] {
  const source = inventory.location(from);
  const plan = suggestPutaway(inventory, source.warehouse, sku, quantity);
  if (plan.unplaced > 0) {
    throw new StockError('capacity_exceeded', `no room in ${source.warehouse} for ${plan.unplaced} of ${quantity} eaches of ${sku}`);
  }
  return plan.suggestions.map((suggestion) => inventory.move({ sku, lot, from, to: suggestion.location, quantity: suggestion.quantity, date, reference: 'putaway' }));
}
