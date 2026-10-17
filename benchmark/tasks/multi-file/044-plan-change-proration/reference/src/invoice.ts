import { daysBetween, type Period } from './calendar.js';
import { format, negate, scale, sum, type Money } from './money.js';
import type { Plan } from './plans.js';

export interface InvoiceLine {
  readonly description: string;
  readonly amount: Money;
}

export interface Invoice {
  readonly id: string;
  readonly customerId: string;
  readonly subscriptionId: string;
  readonly issuedOn: string;
  readonly lines: readonly InvoiceLine[];
  /** The sum of the lines, in the plan's currency. */
  readonly total: Money;
}

/** The charge for one whole period of a plan. */
export function periodLine(plan: Plan, period: Period): InvoiceLine {
  return { description: `${plan.name} (${period.start} to ${period.end})`, amount: plan.price };
}

/**
 * A plan change on `day`: the unused part of the period on `from` is credited, and the rest of the period
 * on `to` is charged. Both are the fraction days left ÷ days in the period, from `day` to the period's end.
 */
export function prorationLines(from: Plan, to: Plan, period: Period, day: string): InvoiceLine[] {
  const left = daysBetween(day, period.end);
  const length = daysBetween(period.start, period.end);
  return [
    { description: `Unused time on ${from.name}`, amount: negate(scale(from.price, left, length)) },
    { description: `Remaining time on ${to.name}`, amount: scale(to.price, left, length) },
  ];
}

/** Credit applied to an invoice: `applied` is the positive amount taken off. */
export function creditLine(applied: Money): InvoiceLine {
  return { description: 'Account credit', amount: negate(applied) };
}

export function buildInvoice(fields: Omit<Invoice, 'total'>, currency: string): Invoice {
  return {
    ...fields,
    lines: [...fields.lines],
    total: sum(
      fields.lines.map((line) => line.amount),
      currency,
    ),
  };
}

/** A plain-text rendering, one line per invoice line and the total last, amounts aligned. */
export function renderInvoice(invoice: Invoice): string {
  const width = Math.max('Total'.length, ...invoice.lines.map((line) => line.description.length));
  const rows = invoice.lines.map((line) => `${line.description.padEnd(width)}  ${format(line.amount)}`);
  return [
    `Invoice ${invoice.id} for ${invoice.customerId}, ${invoice.issuedOn}`,
    ...rows,
    `${'Total'.padEnd(width)}  ${format(invoice.total)}`,
  ].join('\n');
}
