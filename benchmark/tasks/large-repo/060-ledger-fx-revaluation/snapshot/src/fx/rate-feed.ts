import { LedgerError } from '../errors.js';
import { parseCsvRows } from '../import/csv.js';
import type { Rate, RateTable } from './rates.js';

export interface FeedResult {
  readonly loaded: readonly Rate[];
  /** Rows that repeated a pair and day already in the feed: the later row wins, and they are listed here. */
  readonly replaced: readonly string[];
}

/**
 * Loads the treasury's daily rate feed, a CSV with the columns `base,quote,date,rate`, into the table. The
 * whole feed is checked before any rate is set, so a bad row leaves the table as it was.
 */
export function loadRateFeed(table: RateTable, text: string): FeedResult {
  const rows = parseCsvRows(text);
  const header = rows[0]?.map((cell) => cell.trim().toLowerCase()).join(',');
  if (header !== 'base,quote,date,rate') {
    throw new LedgerError('invalid_csv', `line 1: expected the columns base,quote,date,rate (got '${header ?? ''}')`);
  }
  const parsed = new Map<string, { base: string; quote: string; date: string; rate: string }>();
  const replaced: string[] = [];
  rows.slice(1).forEach((cells, offset) => {
    const [rawBase = '', rawQuote = '', date = '', rate = ''] = cells.map((cell) => cell.trim());
    if (rawBase === '' || rawQuote === '' || date === '' || rate === '') {
      throw new LedgerError('invalid_csv', `line ${offset + 2}: every column needs a value`);
    }
    const base = rawBase.toUpperCase();
    const quote = rawQuote.toUpperCase();
    const key = `${base}/${quote}@${date}`;
    if (parsed.has(key)) {
      replaced.push(key);
    }
    parsed.set(key, { base, quote, date, rate });
  });
  // Dry run first: a table that would refuse a row must not have taken the rows before it.
  const scratch = new (table.constructor as new () => RateTable)();
  for (const row of parsed.values()) {
    try {
      scratch.set(row.base, row.quote, row.date, row.rate);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new LedgerError('invalid_csv', `${row.base}/${row.quote} ${row.date}: ${message}`);
    }
  }
  const loaded = [...parsed.values()].map((row) => table.set(row.base, row.quote, row.date, row.rate));
  return { loaded, replaced };
}
