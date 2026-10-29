import { PayError } from '../errors.js';
import { checkDate } from '../util/dates.js';

export type Schedule = 'monthly' | 'semi-monthly' | 'biweekly' | 'weekly';

export type Proration = 'calendar-days' | 'working-days';

/** An income tax bracket on annual taxable pay: `rate` percent of the part up to `upTo` cents (null: no limit). */
export interface Bracket {
  readonly upTo: number | null;
  readonly rate: number;
}

export interface Company {
  readonly code: string;
  readonly name: string;
  readonly currency: string;
  readonly schedule: Schedule;
  /** The first day of a pay period, for biweekly and weekly schedules. */
  readonly anchor: string;
  /** Days after a period's end that it is paid (biweekly and weekly). */
  readonly payLagDays: number;
  readonly proration: Proration;
  readonly holidays: readonly string[];
  readonly brackets: readonly Bracket[];
  /** Social security: percent of pay, up to a yearly base of `socialCap` cents. */
  readonly socialRate: number;
  readonly socialCap: number;
}

export interface CompanyInput {
  code: string;
  name?: string;
  currency?: string;
  schedule: Schedule;
  anchor?: string;
  payLagDays?: number;
  proration?: Proration;
  holidays?: string[];
  brackets?: Bracket[];
  socialRate?: number;
  socialCap?: number;
}

export const PERIODS_PER_YEAR: Readonly<Record<Schedule, number>> = { monthly: 12, 'semi-monthly': 24, biweekly: 26, weekly: 52 };

export function checkCompany(input: CompanyInput): Company {
  if (!/^[A-Z0-9][A-Z0-9-]{1,15}$/.test(input.code)) {
    throw new PayError('invalid_input', `'${input.code}' is not a company code`);
  }
  if (!(input.schedule in PERIODS_PER_YEAR)) {
    throw new PayError('invalid_input', `'${String(input.schedule)}' is not a pay schedule`);
  }
  const brackets = input.brackets ?? [{ upTo: null, rate: 0 }];
  let previous = 0;
  brackets.forEach((bracket, index) => {
    const last = index === brackets.length - 1;
    if ((bracket.upTo === null) !== last || (bracket.upTo !== null && bracket.upTo <= previous) || bracket.rate < 0 || bracket.rate > 100) {
      throw new PayError('invalid_input', 'brackets rise, each with a rate from 0 to 100, the last without a limit');
    }
    previous = bracket.upTo ?? previous;
  });
  return {
    code: input.code,
    name: input.name ?? input.code,
    currency: input.currency ?? 'USD',
    schedule: input.schedule,
    anchor: checkDate(input.anchor ?? '2025-12-29'),
    payLagDays: input.payLagDays ?? 5,
    proration: input.proration ?? 'calendar-days',
    holidays: [...(input.holidays ?? [])].map((day) => checkDate(day)).sort(),
    brackets,
    socialRate: input.socialRate ?? 0,
    socialCap: input.socialCap ?? 0,
  };
}

export function periodsPerYear(company: Company): number {
  return PERIODS_PER_YEAR[company.schedule];
}
