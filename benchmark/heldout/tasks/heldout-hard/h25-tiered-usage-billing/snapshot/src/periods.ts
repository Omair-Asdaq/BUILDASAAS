import { BillingError } from './errors.js';

/** A billing period: a calendar month, [start, end), as ISO dates. */
export interface Period {
  start: string;
  end: string;
}

const MONTH = /^(\d{4})-(\d{2})$/;

const firstOf = (year: number, month: number): string =>
  `${String(year)}-${String(month).padStart(2, '0')}-01`;

/** The period of a month, `"2026-10"`. */
export function period(month: string): Period {
  const match = MONTH.exec(month);
  if (match === null || Number(match[2]) < 1 || Number(match[2]) > 12) {
    throw new BillingError('invalid_input', `not a month: ${month}`);
  }
  const year = Number(match[1]);
  const index = Number(match[2]);
  return { start: firstOf(year, index), end: index === 12 ? firstOf(year + 1, 1) : firstOf(year, index + 1) };
}

/** The period a moment falls in. */
export function periodOf(at: Date): Period {
  return period(at.toISOString().slice(0, 7));
}

/** The month a period is, `"2026-10"`: what names its invoices. */
export function monthOf(value: Period): string {
  return value.start.slice(0, 7);
}
