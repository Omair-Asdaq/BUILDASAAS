import type { Journal } from '../journal/journal.js';
import { toDecimal } from '../money.js';

function quote(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * An entity's journal as the CSV `importCsv` reads: one row per line, the entry's reference (or its id when
 * it has none) grouping the rows. Foreign-currency lines carry their functional value in `functional`.
 */
export function journalToCsv(journal: Journal, entityId: string): string {
  const rows = [['date', 'reference', 'account', 'debit', 'credit', 'functional', 'memo']];
  for (const entry of journal.list(entityId)) {
    for (const line of entry.lines) {
      const amount = toDecimal(line.amount);
      const foreign = line.amount.currency !== line.functional.currency;
      rows.push([
        entry.date,
        entry.reference ?? entry.id,
        line.account,
        line.side === 'debit' ? amount : '',
        line.side === 'credit' ? amount : '',
        foreign ? toDecimal(line.functional) : '',
        line.memo ?? entry.memo,
      ]);
    }
  }
  return rows.map((row) => row.map(quote).join(',')).join('\n');
}
