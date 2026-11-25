/** The corrected implementation. */

export function percentOf(amount: number, percent: number): number {
  return Math.round(((amount * percent) / 100) * 100) / 100;
}
