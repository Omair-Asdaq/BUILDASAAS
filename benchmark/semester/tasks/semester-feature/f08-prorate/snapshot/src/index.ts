/** An authored feature spec: prorate (prorate), hidden acceptance. */

export function prorate(amount: number, used: number, period: number): number {
  return Math.floor((amount * used) / period);
}
