import { BillingError } from './errors.js';

/** Micros are millionths of the currency unit: 10,000 micros are one cent. */
export const MICROS_PER_CENT = 10_000;

const MICROS_PER_UNIT = 1_000_000;

function requireAmount(value: number, unit: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new BillingError('invalid_input', `not an amount in ${unit}: ${String(value)}`);
  }
  return value;
}

/** Micros to cents, half up: half a cent becomes a cent. Each invoice line is rounded once (README, "Money"). */
export function microsToCents(micros: number): number {
  return Math.floor((requireAmount(micros, 'micros') + MICROS_PER_CENT / 2) / MICROS_PER_CENT);
}

/** 1234567 → `"1,234,567"`. */
export function formatCount(count: number): string {
  return String(requireAmount(count, 'units')).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 123456 → `"1,234.56"`. */
export function formatCents(cents: number): string {
  const whole = requireAmount(cents, 'cents');
  return `${formatCount(Math.floor(whole / 100))}.${String(whole % 100).padStart(2, '0')}`;
}

/** A unit price for people: at least two decimals, and none of the trailing zeros past them. 300 → `"0.0003"`. */
export function formatMicros(micros: number): string {
  const whole = requireAmount(micros, 'micros');
  const fraction = String(whole % MICROS_PER_UNIT)
    .padStart(6, '0')
    .replace(/0+$/, '')
    .padEnd(2, '0');
  return `${formatCount(Math.floor(whole / MICROS_PER_UNIT))}.${fraction}`;
}
