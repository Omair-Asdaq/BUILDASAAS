import { PayError } from '../errors.js';
import type { Payroll } from '../payroll.js';
import type { Deduction } from './plans.js';
import { checkDate } from '../util/dates.js';

export type Tier = 'employee' | 'employee+spouse' | 'family';

export interface BenefitPlan {
  readonly code: string;
  readonly label: string;
  /** Monthly premium per tier, in cents. */
  readonly premiums: Readonly<Record<Tier, number>>;
  /** The share of the premium the employer pays, in percent. */
  readonly employerShare: number;
  /** Whether the employee's share comes off before tax. */
  readonly pretax: boolean;
}

export interface Enrollment {
  readonly employee: string;
  readonly plan: string;
  readonly tier: Tier;
  readonly from: string;
  /** The deduction taking the employee's share each period. */
  readonly deduction: Deduction;
}

const PERIODS_PER_MONTH = { monthly: 1, 'semi-monthly': 1 / 2, biweekly: 12 / 26, weekly: 12 / 52 } as const;

/**
 * Benefit plans and who is enrolled. Enrolling adds a fixed deduction for the employee's share of the
 * monthly premium, converted to the company's pay schedule.
 */
export class Benefits {
  private readonly plans = new Map<string, BenefitPlan>();
  private readonly enrollments: Enrollment[] = [];

  constructor(private readonly payroll: Payroll) {}

  addPlan(plan: BenefitPlan): BenefitPlan {
    if (this.plans.has(plan.code)) {
      throw new PayError('duplicate', `benefit plan ${plan.code} exists`);
    }
    if (plan.employerShare < 0 || plan.employerShare > 100 || Object.values(plan.premiums).some((premium) => !Number.isInteger(premium) || premium < 0)) {
      throw new PayError('invalid_input', `benefit plan ${plan.code} is not valid`);
    }
    this.plans.set(plan.code, plan);
    return plan;
  }

  plan(code: string): BenefitPlan {
    const plan = this.plans.get(code);
    if (plan === undefined) {
      throw new PayError('invalid_input', `no benefit plan ${code}`);
    }
    return plan;
  }

  /** The employee's share of a plan's premium for one pay period, rounded to the cent. */
  employeeCost(code: string, tier: Tier): number {
    const plan = this.plan(code);
    const monthly = plan.premiums[tier] - Math.round((plan.premiums[tier] * plan.employerShare) / 100);
    return Math.round(monthly * PERIODS_PER_MONTH[this.payroll.company.schedule]);
  }

  enroll(employee: string, code: string, tier: Tier, from: string): Enrollment {
    this.payroll.employee(employee);
    const plan = this.plan(code);
    const start = checkDate(from);
    if (this.enrollments.some((enrollment) => enrollment.employee === employee && enrollment.plan === code)) {
      throw new PayError('duplicate', `${employee} is already enrolled in ${code}`);
    }
    const deduction = this.payroll.plans.addDeduction({ employee, code: plan.code, label: plan.label, kind: 'fixed', amount: this.employeeCost(code, tier), pretax: plan.pretax, from: start });
    const enrollment: Enrollment = { employee, plan: code, tier, from: start, deduction };
    this.enrollments.push(enrollment);
    return enrollment;
  }

  enrolled(employee: string): Enrollment[] {
    return this.enrollments.filter((enrollment) => enrollment.employee === employee);
  }

  /** Monthly premiums the employer owes per plan, for enrollments in force on a date. */
  employerInvoice(date: string): { plan: string; enrolled: number; employer: number; employees: number }[] {
    const out = new Map<string, { enrolled: number; employer: number; employees: number }>();
    for (const enrollment of this.enrollments) {
      if (enrollment.from > date) {
        continue;
      }
      const plan = this.plan(enrollment.plan);
      const premium = plan.premiums[enrollment.tier];
      const employer = Math.round((premium * plan.employerShare) / 100);
      const entry = out.get(plan.code) ?? { enrolled: 0, employer: 0, employees: 0 };
      entry.enrolled += 1;
      entry.employer += employer;
      entry.employees += premium - employer;
      out.set(plan.code, entry);
    }
    return [...out].sort(([a], [b]) => (a < b ? -1 : 1)).map(([plan, entry]) => ({ plan, ...entry }));
  }
}
