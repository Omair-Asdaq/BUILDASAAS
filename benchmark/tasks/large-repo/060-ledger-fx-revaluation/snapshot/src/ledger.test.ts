import { describe, expect, it } from 'vitest';

import { STANDARD_CHART } from './accounts/templates.js';
import { LedgerError } from './errors.js';
import { LedgerService } from './service.js';

function refusal(run: () => unknown): string {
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

/** A EUR company on the standard chart, with a USD bank account, January 2026 open. */
function books(): LedgerService {
  const ledger = new LedgerService();
  ledger.addEntity({ id: 'acme-eu', name: 'Acme Europe', functionalCurrency: 'EUR' });
  for (const input of STANDARD_CHART) {
    ledger.addAccount('acme-eu', input);
  }
  ledger.addAccount('acme-eu', { code: '1110', name: 'Bank USD', type: 'asset', currency: 'USD', parent: '1000' });
  ledger.openPeriod('acme-eu', '2026-01');
  return ledger;
}

function capital(ledger: LedgerService, amount = 1_000_000): void {
  ledger.post({
    entityId: 'acme-eu',
    date: '2026-01-02',
    reference: 'CAP-1',
    memo: 'Share capital paid in',
    lines: [
      { account: '1100', debit: amount },
      { account: '3000', credit: amount },
    ],
  });
}

describe('posting', () => {
  it('posts a balanced entry and reports balances signed debit-positive', () => {
    const ledger = books();
    capital(ledger);
    expect(ledger.balance('acme-eu', '1100').functional.amount).toBe(1_000_000);
    expect(ledger.balance('acme-eu', '3000').amount.amount).toBe(-1_000_000);
    expect(ledger.entries('acme-eu')).toHaveLength(1);
  });

  it('refuses an entry that does not balance, and posts nothing', () => {
    const ledger = books();
    expect(
      refusal(() =>
        ledger.post({
          entityId: 'acme-eu',
          date: '2026-01-03',
          lines: [
            { account: '1100', debit: 100 },
            { account: '3000', credit: 99 },
          ],
        }),
      ),
    ).toBe('unbalanced_entry');
    expect(ledger.entries('acme-eu')).toHaveLength(0);
  });

  it('refuses a line with both sides, neither side, or a fraction of a minor unit', () => {
    const ledger = books();
    const post = (line: { account: string; debit?: number; credit?: number }): string =>
      refusal(() => ledger.post({ entityId: 'acme-eu', date: '2026-01-03', lines: [line, { account: '3000', credit: 5 }] }));
    expect(post({ account: '1100', debit: 5, credit: 5 })).toBe('invalid_line');
    expect(post({ account: '1100' })).toBe('invalid_line');
    expect(post({ account: '1100', debit: 2.5 })).toBe('invalid_line');
  });

  it('values a foreign-currency line at the rate of its day', () => {
    const ledger = books();
    ledger.setRate('USD', 'EUR', '2026-01-02', '0.9');
    ledger.post({
      entityId: 'acme-eu',
      date: '2026-01-02',
      lines: [
        { account: '1110', debit: 100_000 },
        { account: '3000', credit: 90_000 },
      ],
    });
    const bank = ledger.balance('acme-eu', '1110');
    expect(bank.amount).toEqual({ amount: 100_000, currency: 'USD' });
    expect(bank.functional).toEqual({ amount: 90_000, currency: 'EUR' });
  });

  it('uses the latest rate on or before the day, and never a later one', () => {
    const ledger = books();
    ledger.setRate('USD', 'EUR', '2026-01-02', '0.90');
    ledger.setRate('USD', 'EUR', '2026-01-10', '0.95');
    const post = (date: string, functional: number): void => {
      ledger.post({
        entityId: 'acme-eu',
        date,
        lines: [
          { account: '1110', debit: 10_000 },
          { account: '3000', credit: functional },
        ],
      });
    };
    post('2026-01-05', 9_000);
    post('2026-01-10', 9_500);
    expect(refusal(() => post('2026-01-01', 9_000))).toBe('missing_rate');
    expect(ledger.balance('acme-eu', '1110').functional.amount).toBe(18_500);
  });

  it('refuses a reference that is already used', () => {
    const ledger = books();
    capital(ledger);
    expect(refusal(() => capital(ledger))).toBe('duplicate_reference');
  });

  it('reverses an entry once, linking the two', () => {
    const ledger = books();
    capital(ledger);
    const [original] = ledger.entries('acme-eu');
    const reversal = ledger.reverse(original?.id ?? '');
    expect(reversal.kind).toBe('reversal');
    expect(reversal.reverses).toBe(original?.id);
    expect(ledger.entry(original?.id ?? '').reversedBy).toBe(reversal.id);
    expect(reversal.lines.map((line) => line.side)).toEqual(['credit', 'debit']);
    expect(ledger.balance('acme-eu', '1100').functional.amount).toBe(0);
    expect(refusal(() => ledger.reverse(original?.id ?? ''))).toBe('already_reversed');
  });
});

describe('periods', () => {
  it('refuses postings in periods that are not open', () => {
    const ledger = books();
    expect(
      refusal(() =>
        ledger.post({
          entityId: 'acme-eu',
          date: '2026-02-01',
          lines: [
            { account: '1100', debit: 5 },
            { account: '3000', credit: 5 },
          ],
        }),
      ),
    ).toBe('period_not_open');
    ledger.closePeriod('acme-eu', '2026-01');
    expect(refusal(() => capital(ledger))).toBe('period_closed');
    ledger.lockPeriod('acme-eu', '2026-01');
    expect(refusal(() => capital(ledger))).toBe('period_locked');
    expect(refusal(() => ledger.reopenPeriod('acme-eu', '2026-01'))).toBe('period_locked');
  });

  it('closes periods in order, and reopens one only while the next is not closed', () => {
    const ledger = books();
    ledger.openPeriod('acme-eu', '2026-02');
    expect(refusal(() => ledger.closePeriod('acme-eu', '2026-02'))).toBe('earlier_period_open');
    ledger.closePeriod('acme-eu', '2026-01');
    ledger.closePeriod('acme-eu', '2026-02');
    expect(refusal(() => ledger.reopenPeriod('acme-eu', '2026-01'))).toBe('later_period_closed');
    ledger.reopenPeriod('acme-eu', '2026-02');
    ledger.reopenPeriod('acme-eu', '2026-01');
    expect(ledger.periodStatus('acme-eu', '2026-01')).toBe('open');
    expect(refusal(() => ledger.openPeriod('acme-eu', '2026-01'))).toBe('period_already_open');
  });

  it('closes a year into retained earnings, and the income statement still shows the year', () => {
    const ledger = new LedgerService();
    ledger.addEntity({ id: 'acme-uk', name: 'Acme UK', functionalCurrency: 'GBP' });
    for (const input of STANDARD_CHART) {
      ledger.addAccount('acme-uk', input);
    }
    ledger.openPeriod('acme-uk', '2026-12');
    ledger.post({ entityId: 'acme-uk', date: '2026-12-05', lines: [{ account: '1100', debit: 50_000 }, { account: '4000', credit: 50_000 }] });
    ledger.post({ entityId: 'acme-uk', date: '2026-12-10', lines: [{ account: '6100', debit: 20_000 }, { account: '1100', credit: 20_000 }] });

    const result = ledger.closePeriod('acme-uk', '2026-12');
    expect(result.closingEntry).not.toBeNull();
    expect(ledger.balance('acme-uk', '4000').functional.amount).toBe(0);
    expect(ledger.balance('acme-uk', '6100').functional.amount).toBe(0);
    expect(ledger.balance('acme-uk', '3200').functional.amount).toBe(-30_000);
    expect(ledger.incomeStatement('acme-uk', '2026-12-01', '2026-12-31').netIncome).toBe(30_000);
    expect(ledger.trialBalance('acme-uk', '2026-12-31').balanced).toBe(true);

    ledger.reopenPeriod('acme-uk', '2026-12');
    expect(ledger.balance('acme-uk', '4000').functional.amount).toBe(-50_000);
    expect(ledger.balance('acme-uk', '3200').functional.amount).toBe(0);
    expect(ledger.incomeStatement('acme-uk', '2026-12-01', '2026-12-31').netIncome).toBe(30_000);
    expect(ledger.closer.closingEntryOf('acme-uk', '2026-12')).toBeNull();
  });
});

describe('accounts and audit', () => {
  it('closes an account only when its balance is zero', () => {
    const ledger = books();
    capital(ledger);
    expect(refusal(() => ledger.closeAccount('acme-eu', '1100'))).toBe('account_not_empty');
    ledger.closeAccount('acme-eu', '1500');
    expect(
      refusal(() =>
        ledger.post({ entityId: 'acme-eu', date: '2026-01-04', lines: [{ account: '1500', debit: 5 }, { account: '3000', credit: 5 }] }),
      ),
    ).toBe('account_closed');
  });

  it('decides whether an account is monetary from its type and name, unless told', () => {
    const ledger = books();
    expect(ledger.chart.get('acme-eu', '1100').monetary).toBe(true);
    expect(ledger.chart.get('acme-eu', '1300').monetary).toBe(false);
    expect(ledger.chart.get('acme-eu', '1500').monetary).toBe(false);
    expect(ledger.chart.get('acme-eu', '2500').monetary).toBe(true);
    expect(ledger.chart.get('acme-eu', '3000').monetary).toBe(false);
    const prepaid = ledger.addAccount('acme-eu', { code: '1400', name: 'Prepaid rent', type: 'asset', monetary: false });
    expect(prepaid.monetary).toBe(false);
  });

  it('records what happened, in order', () => {
    const ledger = books();
    capital(ledger);
    ledger.closePeriod('acme-eu', '2026-01');
    const types = ledger.events({ entityId: 'acme-eu' }).map((event) => event.type);
    expect(types.slice(-3)).toEqual(['period.opened', 'entry.posted', 'period.closed']);
    expect(ledger.events({ type: 'period.closed' })[0]?.detail).toEqual({ period: '2026-01', closingEntry: null });
  });
});

describe('import and reconciliation', () => {
  const csv = [
    'date,reference,account,debit,credit,memo',
    '2026-01-03,INV-1,1200,"1,000.00",,"Invoice 1, consulting"',
    '2026-01-03,INV-1,4100,,1000.00,Invoice 1',
    '2026-01-04,PAY-1,1100,400.00,,',
    '2026-01-04,PAY-1,1200,,400.00,',
  ].join('\n');

  it('imports a CSV journal, one entry per reference', () => {
    const ledger = books();
    const posted = ledger.importCsv('acme-eu', csv);
    expect(posted.map((entry) => entry.reference)).toEqual(['INV-1', 'PAY-1']);
    expect(posted.every((entry) => entry.kind === 'import')).toBe(true);
    expect(posted[0]?.lines[0]?.memo).toBe('Invoice 1, consulting');
    expect(ledger.balance('acme-eu', '1200').functional.amount).toBe(60_000);
  });

  it('imports all or nothing', () => {
    const ledger = books();
    const broken = csv.replace('1200,,400.00,', '1200,,300.00,');
    expect(refusal(() => ledger.importCsv('acme-eu', broken))).toBe('unbalanced_entry');
    expect(ledger.entries('acme-eu')).toHaveLength(0);
    expect(refusal(() => ledger.importCsv('acme-eu', 'date,reference\n2026-01-03,X'))).toBe('invalid_csv');
  });

  it('reconciles the bank by reference, then by amount and date, and clears a line once', () => {
    const ledger = books();
    capital(ledger);
    ledger.post({ entityId: 'acme-eu', date: '2026-01-08', reference: 'RENT-1', lines: [{ account: '6100', debit: 100_000 }, { account: '1100', credit: 100_000 }] });
    ledger.post({ entityId: 'acme-eu', date: '2026-01-15', lines: [{ account: '1100', debit: 50_000 }, { account: '4100', credit: 50_000 }] });
    const statement = {
      asOf: '2026-01-31',
      closingBalance: 950_000,
      lines: [
        { date: '2026-01-02', amount: 1_000_000, description: 'Capital', reference: 'CAP-1' },
        { date: '2026-01-09', amount: -100_000, description: 'Rent' },
        { date: '2026-01-16', amount: 50_000, description: 'Customer' },
      ],
    };
    const report = ledger.reconcile('acme-eu', '1100', statement);
    expect(report.matched).toBe(3);
    expect(report.difference).toBe(0);
    expect(report.reconciled).toBe(true);
    const again = ledger.reconcile('acme-eu', '1100', statement);
    expect(again.matched).toBe(0);
    expect(again.reconciled).toBe(false);
    expect(refusal(() => ledger.reconcile('acme-eu', '1300', statement))).toBe('not_reconcilable');
  });
});
