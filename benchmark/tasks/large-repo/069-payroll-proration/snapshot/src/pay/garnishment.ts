import { PayError } from '../errors.js';
import { roundHalfUp } from '../util/money.js';

export interface GarnishmentOrder {
  readonly id: string;
  /** Percent of disposable earnings the order may take. */
  readonly percent: number;
  /** Disposable earnings below this many cents a period are never taken. */
  readonly protectedAmount: number;
  /** What is still owed, in cents. */
  readonly balance: number;
}

/**
 * What garnishment orders take from a period's disposable earnings (net pay before them), in priority
 * order: each order takes its percent of disposable earnings, at most what leaves the protected amount and
 * at most its balance; later orders share what earlier ones left.
 */
export function garnish(disposable: number, orders: readonly GarnishmentOrder[]): { id: string; amount: number }[] {
  if (!Number.isInteger(disposable)) {
    throw new PayError('invalid_amount', 'disposable earnings are a whole number of cents');
  }
  let left = Math.max(0, disposable);
  return orders.map((order) => {
    if (order.percent <= 0 || order.percent > 100 || order.protectedAmount < 0 || order.balance < 0) {
      throw new PayError('invalid_input', `garnishment ${order.id} is not valid`);
    }
    const byPercent = roundHalfUp((disposable * order.percent) / 100);
    const aboveProtected = Math.max(0, left - order.protectedAmount);
    const amount = Math.max(0, Math.min(byPercent, aboveProtected, order.balance, left));
    left -= amount;
    return { id: order.id, amount };
  });
}
