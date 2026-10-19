import { currency } from './currency.js';
import type { Money } from './money.js';
import type { TrialBalance } from './report.js';

/** `$1,234.56`, `-€0.07`: the symbol, whole units with thousands separated, two decimals. */
export function formatMoney(amount: Money): string {
  const { symbol } = currency(amount.currency);
  const magnitude = Math.abs(amount.minor);
  const whole = Math.floor(magnitude / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const cents = String(magnitude % 100).padStart(2, '0');
  return `${amount.minor < 0 ? '-' : ''}${symbol}${whole}.${cents}`;
}

const LABEL_WIDTH = 24;
const CURRENCY_WIDTH = 6;
const AMOUNT_WIDTH = 16;

/** One line of the report: a label, a currency column, then the debit and credit columns. */
export function reportLine(label: string, code: string, debit: string, credit: string): string {
  return `${label.padEnd(LABEL_WIDTH)}${code.padEnd(CURRENCY_WIDTH)}${debit.padStart(AMOUNT_WIDTH)}${credit.padStart(AMOUNT_WIDTH)}`;
}

/**
 * The trial balance as text: a header, a line per account, a total line per currency, and last the
 * functional totals.
 */
export function renderTrialBalance(balance: TrialBalance): string {
  const lines = [reportLine('Account', 'Cur', 'Debit', 'Credit')];
  for (const row of balance.rows) {
    lines.push(reportLine(row.account, row.currency, formatMoney(row.debit), formatMoney(row.credit)));
  }
  for (const code of Object.keys(balance.totals).sort()) {
    const total = balance.totals[code];
    if (total !== undefined) {
      lines.push(reportLine(`Total ${code}`, code, formatMoney(total.debit), formatMoney(total.credit)));
    }
  }
  const { debit, credit } = balance.functionalTotals;
  lines.push(
    reportLine(`Total ${debit.currency} functional`, debit.currency, formatMoney(debit), formatMoney(credit)),
  );
  return lines.join('\n');
}
