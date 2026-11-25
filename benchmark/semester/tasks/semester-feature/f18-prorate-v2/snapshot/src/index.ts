/** An authored feature spec: prorate (prorate), hidden acceptance. */

export function prorateV2(amount: number, used: number, period: number): number {
  return Math.floor((amount * used) / period);
}
