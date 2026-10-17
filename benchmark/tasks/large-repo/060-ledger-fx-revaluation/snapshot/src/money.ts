import { minorDigits } from './currency.js';
import { LedgerError, ensure } from './errors.js';

/** An integer number of minor units of one currency. */
export interface Money {
  readonly amount: number;
  readonly currency: string;
}

export function money(amount: number, currency: string): Money {
  minorDigits(currency);
  ensure(Number.isSafeInteger(amount), 'invalid_amount', `amount must be an integer of minor units (got ${amount})`);
  return { amount, currency };
}

export function zero(currency: string): Money {
  return money(0, currency);
}

function same(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new LedgerError('currency_mismatch', `cannot combine ${a.currency} with ${b.currency}`);
  }
}

export function add(a: Money, b: Money): Money {
  same(a, b);
  return money(a.amount + b.amount, a.currency);
}

export function subtract(a: Money, b: Money): Money {
  same(a, b);
  return money(a.amount - b.amount, a.currency);
}

export function negate(a: Money): Money {
  return money(a.amount === 0 ? 0 : -a.amount, a.currency);
}

export function isZero(a: Money): boolean {
  return a.amount === 0;
}

export function compare(a: Money, b: Money): number {
  same(a, b);
  return Math.sign(a.amount - b.amount);
}

export function sum(items: readonly Money[], currency: string): Money {
  return items.reduce((total, item) => add(total, item), zero(currency));
}

export function equals(a: Money, b: Money): boolean {
  return a.currency === b.currency && a.amount === b.amount;
}

/** `12345` USD → `'123.45'`; `-5` USD → `'-0.05'`; `700` JPY → `'700'`. */
export function toDecimal(a: Money): string {
  const digits = minorDigits(a.currency);
  const negative = a.amount < 0;
  const units = Math.abs(a.amount).toString().padStart(digits + 1, '0');
  const whole = digits === 0 ? units : units.slice(0, units.length - digits);
  const fraction = digits === 0 ? '' : `.${units.slice(units.length - digits)}`;
  return `${negative ? '-' : ''}${whole}${fraction}`;
}

/** `'1,234.56 USD'`: grouped thousands, the currency's own digits. */
export function format(a: Money): string {
  const decimal = toDecimal(a);
  const negative = decimal.startsWith('-');
  const body = negative ? decimal.slice(1) : decimal;
  const [whole = '0', fraction] = body.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${grouped}${fraction === undefined ? '' : `.${fraction}`} ${a.currency}`;
}

/**
 * Parses a decimal amount written in major units (`'1234.5'`, `'-0.07'`, `'1,200.00'`) into minor units.
 * More decimals than the currency has are refused rather than rounded: an import must not move money.
 */
export function parseDecimal(text: string, currency: string): Money {
  const digits = minorDigits(currency);
  const cleaned = text.trim().replace(/,/g, '');
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(cleaned);
  if (match === null) {
    throw new LedgerError('invalid_amount', `'${text}' is not an amount`);
  }
  const [, sign, whole = '0', fraction = ''] = match;
  ensure(fraction.length <= digits, 'invalid_amount', `'${text}' has more decimals than ${currency} allows`);
  const minor = Number(whole) * 10 ** digits + Number(fraction.padEnd(digits, '0') || '0');
  ensure(Number.isSafeInteger(minor), 'invalid_amount', `'${text}' is too large`);
  return money(sign === '-' && minor !== 0 ? -minor : minor, currency);
}
