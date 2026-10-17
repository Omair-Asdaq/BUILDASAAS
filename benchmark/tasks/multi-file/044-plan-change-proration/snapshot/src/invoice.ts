import type { Period } from './calendar.js';
import { format, sum, type Money } from './money.js';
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
