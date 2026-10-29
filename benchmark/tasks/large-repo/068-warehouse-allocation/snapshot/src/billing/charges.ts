import type { Inventory } from '../inventory/inventory.js';
import { compareDates, daysBetween } from '../util/dates.js';

export interface Tariff {
  /** Per each received. */
  readonly receiving: number;
  /** Per pick task confirmed. */
  readonly picking: number;
  /** Per each shipped. */
  readonly shipping: number;
  /** Per each per day in storage. */
  readonly storage: number;
}

export interface Charges {
  readonly receiving: number;
  readonly picking: number;
  readonly shipping: number;
  readonly storage: number;
  readonly total: number;
}

const cents = (value: number) => Math.round(value * 100) / 100;

/**
 * Handling and storage charges between two dates (inclusive): handling per movement in the period, storage
 * per each held at the end of every day of the period.
 */
export function charges(inventory: Inventory, tariff: Tariff, from: string, to: string): Charges {
  const movements = inventory.ledger.between(from, to);
  const receiving = movements.filter((movement) => movement.kind === 'receipt').reduce((total, movement) => total + movement.quantity, 0) * tariff.receiving;
  const picking = movements.filter((movement) => movement.kind === 'pick').length * tariff.picking;
  const shipping = movements.filter((movement) => movement.kind === 'ship').reduce((total, movement) => total + movement.quantity, 0) * tariff.shipping;
  let held = inventory.ledger
    .all()
    .filter((movement) => compareDates(movement.date, from) < 0)
    .reduce((total, movement) => total + (movement.to === null ? 0 : movement.quantity) - (movement.from === null ? 0 : movement.quantity), 0);
  let eachDays = 0;
  for (let day = 0; day <= daysBetween(from, to); day += 1) {
    const date = new Date(Date.parse(`${from}T00:00:00Z`) + day * 86_400_000).toISOString().slice(0, 10);
    held += movements
      .filter((movement) => movement.date === date)
      .reduce((total, movement) => total + (movement.to === null ? 0 : movement.quantity) - (movement.from === null ? 0 : movement.quantity), 0);
    eachDays += held;
  }
  const storage = eachDays * tariff.storage;
  return { receiving: cents(receiving), picking: cents(picking), shipping: cents(shipping), storage: cents(storage), total: cents(receiving + picking + shipping + storage) };
}
