import type { Invoice, InvoiceLine } from './invoices.js';
import { formatCents, formatCount, formatMicros } from './money.js';
import { monthOf } from './periods.js';

function label(line: InvoiceLine): string {
  if (line.item === 'base') {
    return 'Base fee';
  }
  return line.tier === null ? line.item : `${line.item} (tier ${String(line.tier)})`;
}

function detail(line: InvoiceLine): string {
  return line.unitPriceMicros === null ? '' : `${formatCount(line.quantity)} × ${formatMicros(line.unitPriceMicros)}`;
}

/** An invoice as text: a header, a row per line, and the total. */
export function renderInvoice(invoice: Invoice): string {
  const header = `Invoice ${invoice.id} — ${invoice.customerId}, ${monthOf(invoice.period)} (${invoice.status})`;
  const rows = invoice.lines.map(
    (line) => `${label(line).padEnd(20)}${detail(line).padEnd(24)}${formatCents(line.amountCents).padStart(12)}`,
  );
  return [header, ...rows, `${'Total'.padEnd(44)}${formatCents(invoice.totalCents).padStart(12)}`].join('\n');
}
