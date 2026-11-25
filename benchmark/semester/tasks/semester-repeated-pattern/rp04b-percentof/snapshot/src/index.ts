/** Repeated-pattern pair 4, surface b: a fractional amount loses its cents. */

export function percentOf(amount: number, percent: number): number {
  return Math.floor(((amount * percent) / 100) * 100) / 100;
}
