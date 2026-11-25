/** The corrected implementation. */

export function invoiceShare(amount: number, parts: number): number {
  return Math.round((amount / parts) * 100) / 100;
}
