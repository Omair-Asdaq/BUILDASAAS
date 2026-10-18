import { PayError } from '../errors.js';
import type { Payroll } from '../payroll.js';
import type { Loan } from './plans.js';
import { computePayslip } from './payslip.js';

/**
 * A salary advance: a loan repaid in full from the next period's pay. It may not be more than
 * `maxShare` percent of the net pay the employee is due for the period it is repaid in.
 */
export function grantAdvance(payroll: Payroll, input: { id: string; employee: string; amount: number; repayIn: string; maxShare?: number }): Loan {
  const due = computePayslip(payroll, input.employee, input.repayIn);
  if (due === null) {
    throw new PayError('no_contract', `${input.employee} has no pay in ${input.repayIn} to repay an advance from`);
  }
  const limit = Math.floor((due.net * (input.maxShare ?? 50)) / 100);
  if (input.amount > limit) {
    throw new PayError('invalid_amount', `an advance of ${input.amount} is more than ${limit}, ${input.maxShare ?? 50}% of the net pay due in ${input.repayIn}`);
  }
  return payroll.plans.addLoan({ id: input.id, employee: input.employee, principal: input.amount, installment: input.amount, startPeriod: input.repayIn });
}
