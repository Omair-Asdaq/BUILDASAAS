/** The corrected implementation. */

export function prorate(amount: number, used: number, period: number): number {
  return Math.round(((amount * used) / period) * 100) / 100;
}
