import { LedgerError } from '../errors.js';
import type { EntryInput, LineInput } from '../journal/entry.js';
import { parseDecimal } from '../money.js';

/** What the parser needs to know about the entity it imports into. */
export interface CsvContext {
  readonly entityId: string;
  readonly functionalCurrency: string;
  currencyOf(account: string): string;
}

const REQUIRED = ['date', 'reference', 'account', 'debit', 'credit', 'memo'];

/** RFC 4180 rows: quoted fields may hold commas, doubled quotes and line breaks. */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let index = 0;
  while (index < text.length) {
    const char = text[index] as string;
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index += 2;
        continue;
      }
      if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
      index += 1;
      continue;
    }
    if (char === '"' && field === '') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') {
        index += 1;
      }
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
    index += 1;
  }
  if (quoted) {
    throw new LedgerError('invalid_csv', 'the file ends inside a quoted field');
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => !(cells.length === 1 && cells[0] === ''));
}

/**
 * Journal entries from a CSV export: one row per line, rows sharing a reference forming one entry, in the
 * order references first appear. Debit and credit are written in major units of the account's currency;
 * an optional `functional` column gives the functional value of a foreign-currency line.
 */
export function journalFromCsv(text: string, context: CsvContext): EntryInput[] {
  const rows = parseCsvRows(text);
  const header = rows[0]?.map((cell) => cell.trim().toLowerCase());
  if (header === undefined) {
    throw new LedgerError('invalid_csv', 'the file is empty');
  }
  for (const column of REQUIRED) {
    if (!header.includes(column)) {
      throw new LedgerError('invalid_csv', `line 1: missing column '${column}'`);
    }
  }
  const at = (cells: string[], column: string): string => (cells[header.indexOf(column)] ?? '').trim();
  const entries = new Map<string, EntryInput>();
  rows.slice(1).forEach((cells, offset) => {
    const lineNo = offset + 2;
    const fail = (message: string): never => {
      throw new LedgerError('invalid_csv', `line ${lineNo}: ${message}`);
    };
    const reference = at(cells, 'reference');
    if (reference === '') {
      fail('a row needs a reference');
    }
    const date = at(cells, 'date');
    const account = at(cells, 'account');
    let currency: string;
    try {
      currency = context.currencyOf(account);
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
    const line: LineInput = { account };
    try {
      const debit = at(cells, 'debit');
      const credit = at(cells, 'credit');
      if (debit !== '') {
        line.debit = parseDecimal(debit, currency).amount;
      }
      if (credit !== '') {
        line.credit = parseDecimal(credit, currency).amount;
      }
      const functional = header.includes('functional') ? at(cells, 'functional') : '';
      if (functional !== '') {
        line.functional = parseDecimal(functional, context.functionalCurrency).amount;
      }
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
    const memo = at(cells, 'memo');
    if (memo !== '') {
      line.memo = memo;
    }
    const existing = entries.get(reference);
    if (existing === undefined) {
      entries.set(reference, { entityId: context.entityId, date, reference, memo, lines: [line] });
    } else {
      if (existing.date !== date) {
        fail(`reference ${reference} has rows on ${existing.date} and ${date}`);
      }
      existing.lines.push(line);
    }
  });
  return [...entries.values()];
}
