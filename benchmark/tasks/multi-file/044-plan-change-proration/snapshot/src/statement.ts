import type { Invoice } from './invoice.js';
import { add, format, zero, type Money } from './money.js';

export interface StatementRow {
  readonly invoiceId: string;
  readonly issuedOn: string;
  readonly amount: Money;
  /** The running total of every invoice up to and including this one. */
  readonly balance: Money;
}

export interface Statement {
  readonly customerId: string;
  readonly currency: string;
  readonly rows: readonly StatementRow[];
  readonly total: Money;
}

/**
 * A customer's statement in one currency: their invoices in the order they were issued, each with the
 * running total. An invoice in another currency belongs to that currency's statement.
 */
export function statementFor(customerId: string, invoices: readonly Invoice[], currency: string): Statement {
  let balance = zero(currency);
  const rows: StatementRow[] = [];
  for (const invoice of invoices) {
    if (invoice.customerId !== customerId || invoice.total.currency !== currency) {
      continue;
    }
    balance = add(balance, invoice.total);
    rows.push({ invoiceId: invoice.id, issuedOn: invoice.issuedOn, amount: invoice.total, balance });
  }
  return { customerId, currency, rows, total: balance };
}

/** One line per invoice, amounts right-aligned, and the balance last. */
export function renderStatement(statement: Statement): string {
  const rows = statement.rows.map(
    (row) =>
      `${row.issuedOn}  ${row.invoiceId.padEnd(8)}${format(row.amount).padStart(14)}${format(row.balance).padStart(14)}`,
  );
  return [
    `Statement for ${statement.customerId} (${statement.currency})`,
    ...rows,
    `Balance: ${format(statement.total)}`,
  ].join('\n');
}
