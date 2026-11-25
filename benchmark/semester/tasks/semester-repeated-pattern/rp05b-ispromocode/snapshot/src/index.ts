/** Repeated-pattern pair 5, surface b: a validator accepts a prefix. */

export function isPromoCode(value: string): boolean {
  return /^[A-Z]{3}[0-9]{2}/.test(value);
}
