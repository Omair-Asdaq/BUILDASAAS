/** The corrected implementation. */

export function prorateV2(amount: number, used: number, period: number): number {
  return Math.round(((amount * used) / period) * 100) / 100;
}
