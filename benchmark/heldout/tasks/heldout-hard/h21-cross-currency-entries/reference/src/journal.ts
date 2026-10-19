import type { Account } from './accounts.js';
import type { Side } from './entry.js';
import { LedgerError } from './errors.js';
import { Ledger } from './ledger.js';
import { money } from './money.js';
import type { RateQuote } from './rates.js';

export interface LineRecord {
  account: string;
  side: Side;
  currency: string;
  minor: number;
  /** The functional amount as posted, in minor units of the journal's functional currency. */
  functionalMinor: number;
}

export interface EntryRecord {
  id: string;
  date: string;
  memo: string;
  lines: LineRecord[];
}

/** A written journal: everything needed to rebuild the ledger exactly as it was. */
export interface JournalRecord {
  version: 1;
  functionalCurrency: string;
  accounts: Account[];
  rates: RateQuote[];
  entries: EntryRecord[];
}

export function writeJournal(ledger: Ledger): string {
  const record: JournalRecord = {
    version: 1,
    functionalCurrency: ledger.functionalCurrency,
    accounts: ledger.chart.all(),
    rates: ledger.rates.quotes(),
    entries: ledger.entries().map((entry) => ({
      id: entry.id,
      date: entry.date,
      memo: entry.memo,
      lines: entry.lines.map((line) => ({
        account: line.account,
        side: line.side,
        currency: line.amount.currency,
        minor: line.amount.minor,
        functionalMinor: line.functional.minor,
      })),
    })),
  };
  return JSON.stringify(record);
}

function refuse(reason: string): never {
  throw new LedgerError('invalid_record', `not a journal: ${reason}`);
}

/** Rebuilds the ledger a journal describes. Every part is checked as it is put back. */
export function readJournal(text: string): Ledger {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    refuse('not JSON');
  }
  if (parsed === null || typeof parsed !== 'object') {
    refuse('not an object');
  }
  const record = parsed as Partial<JournalRecord>;
  if (record.version !== 1) {
    refuse(`unknown version ${String(record.version)}`);
  }
  if (typeof record.functionalCurrency !== 'string') {
    refuse('no functional currency');
  }
  if (!Array.isArray(record.accounts) || !Array.isArray(record.rates) || !Array.isArray(record.entries)) {
    refuse('a section is missing');
  }
  const functionalCurrency = record.functionalCurrency;
  const ledger = new Ledger({ functionalCurrency });
  for (const account of record.accounts) {
    ledger.openAccount(account);
  }
  for (const quote of record.rates) {
    ledger.rates.set(quote.day, quote.from, quote.to, quote.ppm);
  }
  for (const entry of record.entries) {
    ledger.restore({
      id: entry.id,
      date: entry.date,
      memo: entry.memo,
      lines: entry.lines.map((line) => {
        if (!Number.isSafeInteger(line.functionalMinor)) {
          refuse(`a line of ${entry.id} has no functional amount`);
        }
        return {
          account: line.account,
          side: line.side,
          amount: money(line.currency, line.minor),
          functional: money(functionalCurrency, line.functionalMinor),
        };
      }),
    });
  }
  return ledger;
}
