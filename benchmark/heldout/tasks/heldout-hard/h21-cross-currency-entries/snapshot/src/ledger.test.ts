import { describe, expect, it } from 'vitest';

import { assertDay } from './calendar.js';
import { LedgerError } from './errors.js';
import { formatMoney, renderTrialBalance } from './format.js';
import { readJournal, writeJournal } from './journal.js';
import { Ledger } from './ledger.js';
import { add, money, scaleHalfEven } from './money.js';
import { trialBalance, translatedBalance } from './report.js';

const usd = (minor: number) => ({ currency: 'USD', minor });
const eur = (minor: number) => ({ currency: 'EUR', minor });

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof LedgerError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected a LedgerError');
}

function books(): Ledger {
  const ledger = new Ledger();
  ledger.openAccount({ code: 'cash-usd', name: 'Cash (USD)', kind: 'asset', currency: 'USD' });
  ledger.openAccount({ code: 'bank-eur', name: 'Bank (EUR)', kind: 'asset', currency: 'EUR' });
  ledger.openAccount({ code: 'sales', name: 'Sales', kind: 'income', currency: 'USD' });
  ledger.openAccount({ code: 'sales-eur', name: 'Sales (EUR)', kind: 'income', currency: 'EUR' });
  ledger.openAccount({ code: 'rent', name: 'Rent', kind: 'expense', currency: 'USD' });
  ledger.openAccount({ code: 'equity', name: 'Owner equity', kind: 'equity', currency: 'USD' });
  ledger.rates.set('2026-01-01', 'EUR', 'USD', 1_100_000);
  return ledger;
}

function busyBooks(): Ledger {
  const ledger = books();
  ledger.post({
    date: '2026-01-05',
    memo: 'Owner investment',
    lines: [
      { account: 'cash-usd', debit: 50_000 },
      { account: 'equity', credit: 50_000 },
    ],
  });
  ledger.post({
    date: '2026-01-06',
    memo: 'January rent',
    lines: [
      { account: 'rent', debit: 12_000 },
      { account: 'cash-usd', credit: 12_000 },
    ],
  });
  ledger.post({
    date: '2026-02-01',
    memo: 'Invoice 7 paid',
    lines: [
      { account: 'bank-eur', debit: 4_000 },
      { account: 'sales-eur', credit: 4_000 },
    ],
  });
  return ledger;
}

describe('money', () => {
  it('scales and rounds half to even, in integers', () => {
    expect(scaleHalfEven(25, 1, 10)).toBe(2);
    expect(scaleHalfEven(35, 1, 10)).toBe(4);
    expect(scaleHalfEven(26, 1, 10)).toBe(3);
    expect(scaleHalfEven(-25, 1, 10)).toBe(-2);
    expect(scaleHalfEven(-4, 1, 10)).toBe(0);
  });

  it('never adds two currencies', () => {
    expect(code(() => add(money('USD', 1), money('EUR', 1)))).toBe('currency_mismatch');
    expect(code(() => money('USD', 1.5))).toBe('invalid_amount');
    expect(code(() => money('XYZ', 1))).toBe('unknown_currency');
  });

  it('formats an amount with its symbol, thousands and two decimals', () => {
    expect(formatMoney(usd(123_456_789))).toBe('$1,234,567.89');
    expect(formatMoney(eur(-7))).toBe('-€0.07');
    expect(formatMoney({ currency: 'CHF', minor: 100 })).toBe('CHF 1.00');
  });
});

describe('the chart and the journal', () => {
  it('refuses a day that is not a calendar date', () => {
    expect(code(() => assertDay('2026-02-30'))).toBe('invalid_day');
    expect(code(() => assertDay('2026-2-3'))).toBe('invalid_day');
    expect(() => assertDay('2028-02-29')).not.toThrow();
  });

  it('refuses a duplicate account and an unknown one', () => {
    const ledger = books();
    expect(
      code(() => ledger.openAccount({ code: 'rent', name: 'Rent again', kind: 'expense', currency: 'USD' })),
    ).toBe('duplicate_account');
    expect(code(() => ledger.balance('nope'))).toBe('unknown_account');
  });

  it('posts a balanced entry and numbers entries in order', () => {
    const ledger = busyBooks();
    const ids = ledger.entries().map((entry) => entry.id);
    expect(ids).toEqual(['je-0001', 'je-0002', 'je-0003']);
    expect(ledger.entries()[0]?.lines[0]).toMatchObject({
      account: 'cash-usd',
      side: 'debit',
      amount: usd(50_000),
    });
    expect(ledger.balance('cash-usd')).toEqual(usd(38_000));
    expect(ledger.balance('equity')).toEqual(usd(50_000));
  });

  it('refuses an unbalanced entry and posts nothing', () => {
    const ledger = books();
    expect(
      code(() =>
        ledger.post({
          date: '2026-01-05',
          memo: 'Typo',
          lines: [
            { account: 'cash-usd', debit: 100 },
            { account: 'sales', credit: 90 },
          ],
        }),
      ),
    ).toBe('unbalanced');
    expect(ledger.entries()).toHaveLength(0);
  });

  it('refuses a line with both sides, a non-positive amount, or an unknown account', () => {
    const ledger = books();
    const post = (lines: { account: string; debit?: number; credit?: number }[]) => () =>
      ledger.post({ date: '2026-01-05', memo: 'Bad line', lines });
    expect(
      code(post([{ account: 'cash-usd', debit: 1, credit: 1 }, { account: 'sales', credit: 1 }])),
    ).toBe('invalid_entry');
    expect(code(post([{ account: 'cash-usd', debit: 0 }, { account: 'sales', credit: 0 }]))).toBe(
      'invalid_amount',
    );
    expect(code(post([{ account: 'safe', debit: 1 }, { account: 'sales', credit: 1 }]))).toBe(
      'unknown_account',
    );
    expect(ledger.entries()).toHaveLength(0);
  });

  it('keeps each account in its own currency', () => {
    const ledger = busyBooks();
    expect(ledger.balance('bank-eur')).toEqual(eur(4_000));
    expect(ledger.balance('sales-eur')).toEqual(eur(4_000));
  });
});

describe('rates', () => {
  it('uses the latest rate on or before a day, and has none before the first', () => {
    const ledger = books();
    ledger.rates.set('2026-03-01', 'EUR', 'USD', 1_080_000);
    expect(ledger.rates.rateOn('2026-02-28', 'EUR', 'USD')).toBe(1_100_000);
    expect(ledger.rates.rateOn('2026-03-01', 'EUR', 'USD')).toBe(1_080_000);
    expect(ledger.rates.rateOn('2026-03-15', 'EUR', 'USD')).toBe(1_080_000);
    expect(code(() => ledger.rates.rateOn('2025-12-31', 'EUR', 'USD'))).toBe('no_rate');
    expect(code(() => ledger.rates.rateOn('2026-03-15', 'USD', 'EUR'))).toBe('no_rate');
  });

  it('translates a balance at the rate in force, rounding half to even', () => {
    const ledger = busyBooks();
    ledger.rates.set('2026-02-10', 'EUR', 'USD', 1_082_500);
    // 4000 × 1.1 = 4400; 4000 × 1.0825 = 4330.
    expect(translatedBalance(ledger, 'bank-eur', '2026-02-09')).toEqual(usd(4_400));
    expect(translatedBalance(ledger, 'bank-eur', '2026-02-10')).toEqual(usd(4_330));
    // 10 × 1.0825 = 10.825 → 11; 2 × 1.0825 = 2.165 → 2.
    expect(ledger.rates.convert(eur(10), 'USD', '2026-02-10')).toEqual(usd(11));
    expect(ledger.rates.convert(eur(2), 'USD', '2026-02-10')).toEqual(usd(2));
  });
});

describe('reports', () => {
  it('lists every account with its debits and credits, and totals each currency', () => {
    const balance = trialBalance(busyBooks());
    expect(balance.rows.map((row) => row.account)).toEqual([
      'bank-eur',
      'cash-usd',
      'equity',
      'rent',
      'sales',
      'sales-eur',
    ]);
    expect(balance.rows.find((row) => row.account === 'cash-usd')).toMatchObject({
      debit: usd(50_000),
      credit: usd(12_000),
    });
    expect(balance.totals).toEqual({
      EUR: { debit: eur(4_000), credit: eur(4_000) },
      USD: { debit: usd(62_000), credit: usd(62_000) },
    });
  });

  it('renders the trial balance with a line per account and a total line per currency', () => {
    const lines = renderTrialBalance(trialBalance(busyBooks())).split('\n');
    const words = (line: string) => line.trim().split(/\s+/);
    expect(words(lines[0] ?? '')).toEqual(['Account', 'Cur', 'Debit', 'Credit']);
    expect(lines.map(words)).toContainEqual(['cash-usd', 'USD', '$500.00', '$120.00']);
    expect(lines.map(words)).toContainEqual(['Total', 'EUR', 'EUR', '€40.00', '€40.00']);
    expect(lines.map(words)).toContainEqual(['Total', 'USD', 'USD', '$620.00', '$620.00']);
  });

  it('writes the journal and reads it back to the same ledger', () => {
    const ledger = busyBooks();
    const restored = readJournal(writeJournal(ledger));
    expect(restored.entries()).toEqual(ledger.entries());
    expect(restored.balance('cash-usd')).toEqual(ledger.balance('cash-usd'));
    expect(restored.rates.rateOn('2026-01-15', 'EUR', 'USD')).toBe(1_100_000);
    expect(code(() => readJournal('{"version":9}'))).toBe('invalid_record');
    expect(code(() => readJournal('not json'))).toBe('invalid_record');
  });
});
