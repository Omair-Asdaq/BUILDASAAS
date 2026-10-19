import { Chart, debitNormal } from './accounts.js';
import type { Account } from './accounts.js';
import { assertCurrency } from './currency.js';
import { assertBalanced, buildEntry } from './entry.js';
import type { Entry, EntryInput } from './entry.js';
import { LedgerError } from './errors.js';
import { add, subtract, zero } from './money.js';
import type { Money } from './money.js';
import { RateTable } from './rates.js';

export interface LedgerOptions {
  /** The currency every report is in. USD unless given. */
  functionalCurrency?: string;
}

/** The chart, the rates and the journal. Entries are immutable once posted. */
export class Ledger {
  readonly functionalCurrency: string;
  readonly chart = new Chart();
  readonly rates = new RateTable();
  private readonly journal: Entry[] = [];

  constructor(options: LedgerOptions = {}) {
    this.functionalCurrency = options.functionalCurrency ?? 'USD';
    assertCurrency(this.functionalCurrency);
  }

  openAccount(account: Account): Account {
    return this.chart.open(account);
  }

  private nextId(): string {
    return `je-${String(this.journal.length + 1).padStart(4, '0')}`;
  }

  /** Posts an entry, valuing each line at the rate in force on its date, and returns it. */
  post(input: EntryInput): Entry {
    const entry = buildEntry(this.nextId(), input, this.chart, {
      functionalCurrency: this.functionalCurrency,
      rates: this.rates,
    });
    this.journal.push(entry);
    return entry;
  }

  /**
   * Puts back an entry read from a written journal. It is checked as a posted entry is — next in sequence,
   * on open accounts, each line in its account's currency and valued in the functional currency, balanced —
   * and kept exactly as it was written: its functional amounts are not recomputed.
   */
  restore(entry: Entry): void {
    if (entry.id !== this.nextId()) {
      throw new LedgerError(
        'invalid_record',
        `entry ${entry.id} is out of sequence (expected ${this.nextId()})`,
      );
    }
    for (const line of entry.lines) {
      const account = this.chart.get(line.account);
      if (line.amount.currency !== account.currency) {
        throw new LedgerError(
          'currency_mismatch',
          `a line on ${account.code} is in ${line.amount.currency}, not ${account.currency}`,
        );
      }
      if (line.functional.currency !== this.functionalCurrency) {
        throw new LedgerError(
          'currency_mismatch',
          `a line on ${account.code} is valued in ${line.functional.currency}, not ${this.functionalCurrency}`,
        );
      }
    }
    assertBalanced(entry.lines);
    this.journal.push(entry);
  }

  entries(): readonly Entry[] {
    return [...this.journal];
  }

  /** The account's balance in its own currency, positive on its normal side. */
  balance(code: string): Money {
    const account = this.chart.get(code);
    let total = zero(account.currency);
    for (const entry of this.journal) {
      for (const line of entry.lines) {
        if (line.account !== code) {
          continue;
        }
        const grows = (line.side === 'debit') === debitNormal(account.kind);
        total = grows ? add(total, line.amount) : subtract(total, line.amount);
      }
    }
    return total;
  }
}
