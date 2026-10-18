import { PayError } from '../errors.js';
import type { Company } from '../model/company.js';
import { incomeTax, socialSecurity } from './tax.js';

/** Net pay from a gross amount with no deductions but income tax and social security. */
export function netFromGross(company: Company, gross: number, socialBaseSoFar = 0): number {
  return gross - incomeTax(company, gross) - socialSecurity(company, gross, socialBaseSoFar).amount;
}

/**
 * The smallest gross amount whose net pay (income tax and social security only) reaches `net`: a bonus
 * "grossed up" so the employee receives `net`.
 */
export function grossUp(company: Company, net: number, socialBaseSoFar = 0): number {
  if (!Number.isInteger(net) || net < 0) {
    throw new PayError('invalid_amount', 'a net amount is a whole number of cents');
  }
  let low = net;
  let high = Math.max(net, 1);
  while (netFromGross(company, high, socialBaseSoFar) < net) {
    high *= 2;
    if (high > 1e12) {
      throw new PayError('invalid_amount', `no gross pay gives a net of ${net}`);
    }
  }
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (netFromGross(company, mid, socialBaseSoFar) >= net) {
      high = mid;
    } else {
      low = mid + 1;
    }
  }
  return low;
}
