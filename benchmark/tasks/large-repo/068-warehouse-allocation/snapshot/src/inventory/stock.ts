import { StockError } from '../errors.js';
import type { Movement } from './ledger.js';

export interface Balance {
  readonly location: string;
  readonly sku: string;
  readonly lot: string;
  readonly quantity: number;
}

export interface BalanceFilter {
  readonly sku?: string;
  readonly lot?: string;
  readonly location?: string;
  readonly locations?: ReadonlySet<string>;
}

export function balanceKey(location: string, sku: string, lot: string): string {
  return `${location}|${sku}|${lot}`;
}

/** On hand by location, SKU and lot; empty balances are dropped. */
export class Stock {
  private readonly balances = new Map<string, Balance>();

  get(location: string, sku: string, lot: string): number {
    return this.balances.get(balanceKey(location, sku, lot))?.quantity ?? 0;
  }

  add(location: string, sku: string, lot: string, quantity: number): void {
    const next = this.get(location, sku, lot) + quantity;
    if (next < 0) {
      throw new StockError('insufficient_stock', `${location} holds ${this.get(location, sku, lot)} of ${sku} lot ${lot}, not ${-quantity}`);
    }
    if (next === 0) {
      this.balances.delete(balanceKey(location, sku, lot));
    } else {
      this.balances.set(balanceKey(location, sku, lot), { location, sku, lot, quantity: next });
    }
  }

  apply(movement: Movement): void {
    if (movement.from !== null) {
      this.add(movement.from, movement.sku, movement.lot, -movement.quantity);
    }
    if (movement.to !== null) {
      this.add(movement.to, movement.sku, movement.lot, movement.quantity);
    }
  }

  /** Balances matching a filter, by location, then SKU, then lot. */
  list(filter: BalanceFilter = {}): Balance[] {
    return [...this.balances.values()]
      .filter((balance) => filter.sku === undefined || balance.sku === filter.sku)
      .filter((balance) => filter.lot === undefined || balance.lot === filter.lot)
      .filter((balance) => filter.location === undefined || balance.location === filter.location)
      .filter((balance) => filter.locations === undefined || filter.locations.has(balance.location))
      .sort((a, b) => (a.location < b.location ? -1 : a.location > b.location ? 1 : a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : a.lot < b.lot ? -1 : a.lot > b.lot ? 1 : 0));
  }

  /** Everything at a location, in eaches. */
  atLocation(location: string): number {
    return this.list({ location }).reduce((total, balance) => total + balance.quantity, 0);
  }

  total(sku: string): number {
    return this.list({ sku }).reduce((total, balance) => total + balance.quantity, 0);
  }
}
