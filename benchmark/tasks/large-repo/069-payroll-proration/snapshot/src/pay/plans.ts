import { PayError } from '../errors.js';
import type { PayPeriod } from '../calendar/periods.js';
import { checkDate, compareDates } from '../util/dates.js';
import { checkCents } from '../util/money.js';

export interface Deduction {
  readonly employee: string;
  readonly code: string;
  readonly label: string;
  /** `percent` of gross pay, or a `fixed` amount of cents each period. */
  readonly kind: 'percent' | 'fixed';
  readonly amount: number;
  readonly pretax: boolean;
  readonly from: string | null;
  readonly to: string | null;
}

export interface Allowance {
  readonly employee: string;
  readonly code: string;
  readonly label: string;
  readonly amount: number;
  readonly from: string | null;
  readonly to: string | null;
}

export interface Bonus {
  readonly employee: string;
  readonly period: string;
  readonly code: string;
  readonly label: string;
  readonly amount: number;
}

export interface Loan {
  readonly id: string;
  readonly employee: string;
  readonly principal: number;
  readonly installment: number;
  /** The first period it is repaid in. */
  readonly startPeriod: string;
  repaid: number;
}

const CODE = /^[A-Z][A-Z0-9_]{1,19}$/;

function active(item: { from: string | null; to: string | null }, period: PayPeriod): boolean {
  return (item.from === null || compareDates(item.from, period.end) <= 0) && (item.to === null || compareDates(item.to, period.start) >= 0);
}

/** Recurring deductions and allowances, one-off bonuses and loans. */
export class Plans {
  private readonly deductions: Deduction[] = [];
  private readonly allowances: Allowance[] = [];
  private readonly bonuses: Bonus[] = [];
  private readonly loans = new Map<string, Loan>();

  addDeduction(input: Omit<Deduction, 'label' | 'from' | 'to'> & { label?: string; from?: string | null; to?: string | null }): Deduction {
    if (!CODE.test(input.code)) {
      throw new PayError('invalid_input', `'${input.code}' is not a deduction code`);
    }
    if (input.kind === 'percent' ? !(input.amount > 0 && input.amount <= 100) : checkCents(input.amount, 'a deduction') <= 0) {
      throw new PayError('invalid_amount', `${input.code}: a percentage is above 0 and at most 100, an amount is positive`);
    }
    const deduction: Deduction = { ...input, label: input.label ?? input.code, from: input.from === undefined || input.from === null ? null : checkDate(input.from), to: input.to === undefined || input.to === null ? null : checkDate(input.to) };
    this.deductions.push(deduction);
    return deduction;
  }

  addAllowance(input: Omit<Allowance, 'label' | 'from' | 'to'> & { label?: string; from?: string | null; to?: string | null }): Allowance {
    if (!CODE.test(input.code) || checkCents(input.amount, 'an allowance') <= 0) {
      throw new PayError('invalid_input', `${input.code}: an allowance has a code and a positive amount`);
    }
    const allowance: Allowance = { ...input, label: input.label ?? input.code, from: input.from ?? null, to: input.to ?? null };
    this.allowances.push(allowance);
    return allowance;
  }

  addBonus(input: Omit<Bonus, 'label' | 'code'> & { code?: string; label?: string }): Bonus {
    checkCents(input.amount, 'a bonus');
    const bonus: Bonus = { ...input, code: input.code ?? 'BONUS', label: input.label ?? 'Bonus' };
    this.bonuses.push(bonus);
    return bonus;
  }

  addLoan(input: Omit<Loan, 'repaid'>): Loan {
    if (this.loans.has(input.id)) {
      throw new PayError('duplicate', `loan ${input.id} exists`);
    }
    if (checkCents(input.principal, 'a principal') <= 0 || checkCents(input.installment, 'an installment') <= 0) {
      throw new PayError('invalid_amount', 'a loan has a positive principal and installment');
    }
    const loan: Loan = { ...input, repaid: 0 };
    this.loans.set(loan.id, loan);
    return loan;
  }

  deductionsFor(employee: string, period: PayPeriod): Deduction[] {
    return this.deductions.filter((deduction) => deduction.employee === employee && active(deduction, period));
  }

  allowancesFor(employee: string, period: PayPeriod): Allowance[] {
    return this.allowances.filter((allowance) => allowance.employee === employee && active(allowance, period));
  }

  bonusesFor(employee: string, period: string): Bonus[] {
    return this.bonuses.filter((bonus) => bonus.employee === employee && bonus.period === period);
  }

  /** Loans being repaid in a period: started by it and not yet paid off. */
  loansFor(employee: string, period: PayPeriod): Loan[] {
    return [...this.loans.values()]
      .filter((loan) => loan.employee === employee && loan.startPeriod <= period.id && loan.repaid < loan.principal)
      .sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  /** Everything recorded, for saving the payroll. */
  all(): { deductions: Deduction[]; allowances: Allowance[]; bonuses: Bonus[]; loans: Loan[] } {
    return { deductions: [...this.deductions], allowances: [...this.allowances], bonuses: [...this.bonuses], loans: [...this.loans.values()].map((loan) => ({ ...loan })) };
  }

  loan(id: string): Loan {
    const loan = this.loans.get(id);
    if (loan === undefined) {
      throw new PayError('invalid_input', `no loan ${id}`);
    }
    return loan;
  }
}
