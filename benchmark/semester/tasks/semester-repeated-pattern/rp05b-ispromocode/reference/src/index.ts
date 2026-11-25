/** The corrected implementation. */

export function isPromoCode(value: string): boolean {
  return /^[A-Z]{3}[0-9]{2}$/.test(value);
}
