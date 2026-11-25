/** Repeated-pattern pair 4, surface a: a fractional amount loses its cents. */

export function invoiceShare(amount: number, parts: number): number {
  return Math.floor((amount / parts) * 100) / 100;
}
