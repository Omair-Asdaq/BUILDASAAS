import type { Inventory } from '../inventory/inventory.js';
import type { Lot } from '../inventory/lots.js';
import { balanceKey } from '../inventory/stock.js';
import { compareWalk, isPickable } from '../model/location.js';
import type { Location } from '../model/location.js';
import type { Sku } from '../model/sku.js';
import { compareDates, daysBetween } from '../util/dates.js';

export interface StockOption {
  readonly location: Location;
  readonly free: number;
}

/** A lot's free eligible stock, locations in walk sequence. */
export interface LotStock {
  readonly lot: Lot;
  readonly options: readonly StockOption[];
}

export interface Take {
  readonly location: string;
  readonly lot: string;
  readonly quantity: number;
}

/** Not held, and (with an expiry) still at least the minimum shelf life, and at least a day, from expiring at the ship date. */
export function lotEligible(lot: Lot, shipDate: string, minShelfLifeDays: number): boolean {
  if (lot.held) {
    return false;
  }
  return lot.expiry === null || daysBetween(shipDate, lot.expiry) >= Math.max(1, minShelfLifeDays);
}

/** Lots with an expiry first (earliest expiry, then received, then code), then the rest (earliest received, then code). */
export function compareRotation(a: Lot, b: Lot): number {
  if ((a.expiry === null) !== (b.expiry === null)) {
    return a.expiry === null ? 1 : -1;
  }
  const expiry = a.expiry !== null && b.expiry !== null ? compareDates(a.expiry, b.expiry) : 0;
  return expiry || compareDates(a.receivedAt, b.receivedAt) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
}

/**
 * The free eligible stock of a SKU in a warehouse, lot by lot in rotation order: pickable locations only,
 * eligible lots only, less what is reserved and what this allocation has already planned.
 */
export function eligibleStock(
  inventory: Inventory,
  warehouse: string,
  sku: string,
  shipDate: string,
  minShelfLifeDays: number,
  planned: ReadonlyMap<string, number> = new Map(),
): LotStock[] {
  const byLot = new Map<string, StockOption[]>();
  for (const location of inventory.locationsIn(warehouse).filter((candidate) => isPickable(candidate))) {
    for (const balance of inventory.stock.list({ sku, location: location.code })) {
      if (!lotEligible(inventory.lots.get(sku, balance.lot), shipDate, minShelfLifeDays)) {
        continue;
      }
      const free = balance.quantity - inventory.reservations.reserved(location.code, sku, balance.lot) - (planned.get(balanceKey(location.code, sku, balance.lot)) ?? 0);
      if (free > 0) {
        byLot.set(balance.lot, [...(byLot.get(balance.lot) ?? []), { location, free }]);
      }
    }
  }
  return [...byLot]
    .map(([code, options]) => ({ lot: inventory.lots.get(sku, code), options: [...options].sort((a, b) => compareWalk(a.location, b.location)) }))
    .sort((a, b) => compareRotation(a.lot, b.lot));
}

/**
 * Where to take `needed` eaches from, lot by lot: whole cases from case-pick locations while at least a
 * case is still needed, then each-pick locations, then any location of the lot.
 */
export function planTakes(sku: Sku, needed: number, lots: readonly LotStock[]): Take[] {
  const takes: Take[] = [];
  let left = needed;
  for (const { lot, options } of lots) {
    if (left <= 0) {
      break;
    }
    const used = new Map<string, number>();
    const free = (option: StockOption) => option.free - (used.get(option.location.code) ?? 0);
    const take = (option: StockOption, quantity: number) => {
      if (quantity <= 0) {
        return;
      }
      used.set(option.location.code, (used.get(option.location.code) ?? 0) + quantity);
      left -= quantity;
      const index = takes.findIndex((existing) => existing.location === option.location.code && existing.lot === lot.code);
      if (index >= 0) {
        const existing = takes[index] as Take;
        takes[index] = { ...existing, quantity: existing.quantity + quantity };
      } else {
        takes.push({ location: option.location.code, lot: lot.code, quantity });
      }
    };
    const caseSize = sku.packs.case;
    if (caseSize !== undefined) {
      for (const option of options.filter((candidate) => candidate.location.pickUnit === 'case')) {
        if (left < caseSize) {
          break;
        }
        take(option, Math.min(Math.floor(left / caseSize), Math.floor(free(option) / caseSize)) * caseSize);
      }
    }
    for (const option of options.filter((candidate) => candidate.location.pickUnit === 'each')) {
      take(option, Math.min(left, free(option)));
    }
    for (const option of options) {
      take(option, Math.min(left, free(option)));
    }
  }
  return takes;
}
