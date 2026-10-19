// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { LedgerError } from '../snapshot/src/errors.js';
import { renderTrialBalance } from '../snapshot/src/format.js';
import { readJournal, writeJournal } from '../snapshot/src/journal.js';
import { Ledger } from '../snapshot/src/ledger.js';
import { trialBalance } from '../snapshot/src/report.js';

// The change under test is new API; it is read through loose views so this file needs nothing new from the
// snapshot's types.
type Money = { currency: string; minor: number };
type ValuedLine = { account: string; side: string; amount: Money; functional: Money };
type ValuedRow = { account: string; functional: { debit: Money; credit: Money } };
type ValuedBalance = { rows: ValuedRow[]; functionalTotals: { debit: Money; credit: Money } };

const usd = (minor: number): Money => ({ currency: 'USD', minor });

function books(): Ledger {
  const ledger = new Ledger();
  ledger.openAccount({ code: 'bank-usd', name: 'Bank (USD)', kind: 'asset', currency: 'USD' });
  ledger.openAccount({ code: 'bank-eur', name: 'Bank (EUR)', kind: 'asset', currency: 'EUR' });
  ledger.openAccount({ code: 'payables-eur', name: 'Suppliers (EUR)', kind: 'liability', currency: 'EUR' });
  ledger.openAccount({ code: 'hosting', name: 'Hosting', kind: 'expense', currency: 'USD' });
  ledger.openAccount({ code: 'fx-gain', name: 'Exchange differences', kind: 'income', currency: 'USD' });
  ledger.rates.set('2026-03-01', 'EUR', 'USD', 1_082_000);
  ledger.rates.set('2026-04-01', 'EUR', 'USD', 1_090_000);
  return ledger;
}

/** €2.50 of hosting paid on 10 March: 250 × 1.082 = 270.5, which is 270 rounded half to even. */
function postHosting(ledger: Ledger, debit = 270) {
  return ledger.post({
    date: '2026-03-10',
    memo: 'Hosting, billed in euros',
    lines: [
      { account: 'hosting', debit },
      { account: 'bank-eur', credit: 250 },
    ],
  });
}

function busyBooks(): Ledger {
  const ledger = books();
  postHosting(ledger);
  ledger.post({
    date: '2026-04-02',
    memo: 'Supplier paid',
    lines: [
      { account: 'payables-eur', debit: 1_000 },
      { account: 'bank-usd', credit: 1_090 },
    ],
  });
  ledger.post({
    date: '2026-04-03',
    memo: 'Euros bought',
    lines: [
      { account: 'bank-eur', debit: 500 },
      { account: 'bank-usd', credit: 545 },
    ],
  });
  return ledger;
}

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

const lines = (entry: { lines: unknown[] } | undefined): ValuedLine[] =>
  (entry?.lines ?? []) as ValuedLine[];

describe('entries across currencies', () => {
  it('posts a payment across currencies, valued at the rate in force and rounded half to even', () => {
    const ledger = books();
    const [hosting, bank] = lines(postHosting(ledger));
    expect(hosting).toMatchObject({ account: 'hosting', amount: usd(270), functional: usd(270) });
    expect(bank).toMatchObject({
      account: 'bank-eur',
      amount: { currency: 'EUR', minor: 250 },
      functional: usd(270),
    });
    expect(ledger.balance('bank-eur')).toEqual({ currency: 'EUR', minor: -250 });
  });

  it('uses the latest rate quoted on or before the entry’s date', () => {
    const ledger = books();
    const march = ledger.post({
      date: '2026-03-31',
      memo: 'Supplier paid',
      lines: [
        { account: 'payables-eur', debit: 1_000 },
        { account: 'bank-usd', credit: 1_082 },
      ],
    });
    const april = ledger.post({
      date: '2026-04-02',
      memo: 'Supplier paid',
      lines: [
        { account: 'payables-eur', debit: 1_000 },
        { account: 'bank-usd', credit: 1_090 },
      ],
    });
    expect(lines(march)[0]?.functional).toEqual(usd(1_082));
    expect(lines(april)[0]?.functional).toEqual(usd(1_090));
  });

  it('refuses an entry with no rate in force, or that does not balance in the functional currency', () => {
    const ledger = books();
    expect(
      code(() =>
        ledger.post({
          date: '2026-02-27',
          memo: 'Before the first rate',
          lines: [
            { account: 'hosting', debit: 270 },
            { account: 'bank-eur', credit: 250 },
          ],
        }),
      ),
    ).toBe('no_rate');
    // 271 against 250 euros, which are worth 270.
    expect(code(() => postHosting(ledger, 271))).toBe('unbalanced');
    expect(ledger.entries()).toHaveLength(0);
  });

  it('needs no rate for lines already in the functional currency', () => {
    const ledger = books();
    const entry = ledger.post({
      date: '2020-01-01',
      memo: 'Before any rate',
      lines: [
        { account: 'hosting', debit: 99 },
        { account: 'bank-usd', credit: 99 },
      ],
    });
    expect(lines(entry).map((line) => line.functional)).toEqual([usd(99), usd(99)]);
  });

  it('values lines in the ledger’s own functional currency', () => {
    const ledger = new Ledger({ functionalCurrency: 'EUR' });
    ledger.openAccount({ code: 'bank-eur', name: 'Bank (EUR)', kind: 'asset', currency: 'EUR' });
    ledger.openAccount({ code: 'bank-usd', name: 'Bank (USD)', kind: 'asset', currency: 'USD' });
    ledger.rates.set('2026-01-01', 'USD', 'EUR', 920_000);
    const entry = ledger.post({
      date: '2026-01-02',
      memo: 'Dollars sold',
      lines: [
        { account: 'bank-eur', debit: 1_150 },
        { account: 'bank-usd', credit: 1_250 },
      ],
    });
    expect(lines(entry).map((line) => line.functional)).toEqual([
      { currency: 'EUR', minor: 1_150 },
      { currency: 'EUR', minor: 1_150 },
    ]);
  });

  it('keeps a posted line’s functional amount when a rate is quoted later for its day', () => {
    const ledger = books();
    postHosting(ledger);
    ledger.rates.set('2026-03-10', 'EUR', 'USD', 2_000_000);
    expect(lines(ledger.entries()[0])[1]?.functional).toEqual(usd(270));
    const balance = trialBalance(ledger) as unknown as ValuedBalance;
    expect(balance.functionalTotals).toEqual({ debit: usd(270), credit: usd(270) });
  });
});

describe('reports in the functional currency', () => {
  it('gives every row its functional debits and credits, and equal functional totals', () => {
    const balance = trialBalance(busyBooks()) as unknown as ValuedBalance;
    const row = (account: string) => balance.rows.find((entry) => entry.account === account)?.functional;
    expect(row('bank-eur')).toEqual({ debit: usd(545), credit: usd(270) });
    expect(row('bank-usd')).toEqual({ debit: usd(0), credit: usd(1_635) });
    expect(row('payables-eur')).toEqual({ debit: usd(1_090), credit: usd(0) });
    expect(row('fx-gain')).toEqual({ debit: usd(0), credit: usd(0) });
    expect(balance.functionalTotals).toEqual({ debit: usd(1_905), credit: usd(1_905) });
  });

  it('ends the rendered trial balance with the functional totals', () => {
    const rendered = renderTrialBalance(trialBalance(busyBooks())).split('\n');
    expect(rendered.at(-1)?.trimEnd()).toMatch(/^Total USD functional\s.*\$19\.05\s+\$19\.05$/);
  });

  it('reads a written journal back with every functional amount as posted', () => {
    const ledger = books();
    postHosting(ledger);
    ledger.rates.set('2026-03-10', 'EUR', 'USD', 2_000_000);
    const restored = readJournal(writeJournal(ledger));
    expect(lines(restored.entries()[0])[1]?.functional).toEqual(usd(270));
    expect((trialBalance(restored) as unknown as ValuedBalance).functionalTotals).toEqual({
      debit: usd(270),
      credit: usd(270),
    });
  });
});
