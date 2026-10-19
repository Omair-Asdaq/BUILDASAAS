import { StoreError } from './errors.js';

/** The currencies an order can be placed in. */
export const CURRENCIES = ['EUR', 'USD', 'GBP'] as const;
export type Currency = (typeof CURRENCIES)[number];

export function isCurrency(value: string): value is Currency {
  return (CURRENCIES as readonly string[]).includes(value);
}

const MAJOR = /^(\d{1,9})\.(\d{2})$/;

/** `"12.50"` → 1250: a decimal string in major units with exactly two decimals. */
export function parseMajor(text: string): number {
  const match = MAJOR.exec(text);
  if (match === null) {
    throw new StoreError('invalid_input', `not an amount with two decimals: "${text}"`);
  }
  return Number(match[1]) * 100 + Number(match[2]);
}

/** 1250 → `"12.50"`. */
export function formatMajor(minor: number): string {
  if (!Number.isSafeInteger(minor) || minor < 0) {
    throw new StoreError('invalid_input', `not an amount in minor units: ${String(minor)}`);
  }
  return `${String(Math.floor(minor / 100))}.${String(minor % 100).padStart(2, '0')}`;
}

/** A line's total in minor units. */
export function lineTotal(qty: number, unitPriceMinor: number): number {
  return qty * unitPriceMinor;
}

/** `"12.50 EUR"`, for people. */
export function display(minor: number, currency: string): string {
  return `${formatMajor(minor)} ${currency}`;
}
