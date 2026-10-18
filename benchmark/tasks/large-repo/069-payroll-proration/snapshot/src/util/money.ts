import { PayError } from '../errors.js';

/** Rounds to a whole number, halves away from zero. */
export function roundHalfUp(value: number): number {
  const rounded = Math.round(Math.abs(value) + 1e-9);
  return value < 0 ? -rounded : rounded;
}

export function checkCents(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new PayError('invalid_amount', `${what} must be a whole number of cents`);
  }
  return value;
}

/** A percentage of an amount in cents, rounded half up. `percent` is e.g. 5 for 5%. */
export function percentOf(cents: number, percent: number): number {
  return roundHalfUp((cents * percent) / 100);
}

/** `1234567` as `12,345.67`, with the currency when given. */
export function formatMoney(cents: number, currency?: string): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const text = `${sign}${whole}.${String(abs % 100).padStart(2, '0')}`;
  return currency === undefined ? text : `${currency} ${text}`;
}

/** `'12,345.67'` (or `'-5'`, `'0.5'`) as cents. */
export function parseMoney(text: string): number {
  const cleaned = text.replace(/,/g, '').trim();
  const match = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (match === null) {
    throw new PayError('invalid_amount', `'${text}' is not an amount`);
  }
  const cents = Number(match[2]) * 100 + Number((match[3] ?? '0').padEnd(2, '0'));
  return match[1] === '-' ? -cents : cents;
}

/**
 * Splits `total` cents in proportion to `weights`, every share whole, the shares adding up to `total`
 * exactly: largest remainders get the leftover cents (earlier ones first on ties).
 */
export function allocate(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((acc, weight) => acc + weight, 0);
  if (sum <= 0) {
    return weights.map(() => 0);
  }
  const raw = weights.map((weight) => (total * weight) / sum);
  const shares = raw.map((value) => Math.floor(value));
  let left = total - shares.reduce((acc, share) => acc + share, 0);
  const order = raw.map((value, index) => ({ index, remainder: value - Math.floor(value) })).sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) {
      break;
    }
    shares[index] = (shares[index] as number) + 1;
    left -= 1;
  }
  return shares;
}

export function sum(values: readonly number[]): number {
  return values.reduce((acc, value) => acc + value, 0);
}
