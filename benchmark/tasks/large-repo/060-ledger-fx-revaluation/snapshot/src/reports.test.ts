import { describe, expect, it } from 'vitest';

import { STANDARD_CHART } from './accounts/templates.js';
import { Budgets } from './budget/budget.js';
import { consolidate } from './consolidation/consolidate.js';
import { lastDay, nextPeriod, parseDate, previousPeriod } from './dates.js';
import { LedgerError } from './errors.js';
import { IntercompanyMatcher } from './intercompany/intercompany.js';
import { format, money, parseDecimal, toDecimal } from './money.js';
import { aging } from './reports/aging.js';
import { renderTrialBalance } from './reports/format.js';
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

function group(): LedgerService {
  const ledger = new LedgerService();
  ledger.addEntity({ id: 'acme-eu', name: 'Acme Europe', functionalCurrency: 'EUR' });
  ledger.addEntity({ id: 'acme-uk', name: 'Acme UK', functionalCurrency: 'GBP' });
  for (const entityId of ['acme-eu', 'acme-uk']) {
    for (const input of STANDARD_CHART) {
      ledger.addAccount(entityId, input);
    }
    ledger.openPeriod(entityId, '2026-01');
  }
  return ledger;
}

function post(ledger: LedgerService, entityId: string, date: string, debit: string, credit: string, amount: number): void {
  ledger.post({ entityId, date, lines: [{ account: debit, debit: amount }, { account: credit, credit: amount }] });
}

describe('statements', () => {
  it('balances the balance sheet, with earnings not yet closed', () => {
    const ledger = group();
    post(ledger, 'acme-eu', '2026-01-02', '1100', '3000', 1_000_000);
    post(ledger, 'acme-eu', '2026-01-05', '1200', '4000', 300_000);
    post(ledger, 'acme-eu', '2026-01-06', '6100', '1100', 100_000);
    const sheet = ledger.balanceSheet('acme-eu', '2026-01-31');
    expect(sheet.totalAssets).toBe(1_200_000);
    expect(sheet.earnings).toBe(200_000);
    expect(sheet.balanced).toBe(true);
    const statement = ledger.incomeStatement('acme-eu', '2026-01-01', '2026-01-31');
    expect([statement.totalIncome, statement.totalExpenses, statement.netIncome]).toEqual([300_000, 100_000, 200_000]);
    expect(statement.income.map((line) => line.code)).toEqual(['4000', '4100']);
  });

  it('renders the trial balance with its totals', () => {
    const ledger = group();
    post(ledger, 'acme-eu', '2026-01-02', '1100', '3000', 1_000_000);
    const text = renderTrialBalance(ledger.trialBalance('acme-eu', '2026-01-31'));
    expect(text).toContain('Trial balance acme-eu as of 2026-01-31 (EUR)');
    expect(text).toMatch(/Total\s+10000\.00\s+10000\.00/);
  });

  it('ages a receivable first in first out', () => {
    const ledger = group();
    ledger.openPeriod('acme-eu', '2026-03');
    post(ledger, 'acme-eu', '2026-01-05', '1200', '4000', 100_000);
    post(ledger, 'acme-eu', '2026-01-20', '1200', '4000', 50_000);
    post(ledger, 'acme-eu', '2026-01-25', '1100', '1200', 120_000);
    post(ledger, 'acme-eu', '2026-03-01', '1200', '4000', 20_000);
    expect(aging(ledger.chart, ledger.journal, 'acme-eu', '1200', '2026-03-10')).toEqual([
      { label: 'current', amount: 20_000 },
      { label: '31-60', amount: 30_000 },
      { label: '61-90', amount: 0 },
      { label: 'over 90', amount: 0 },
    ]);
  });

  it('compares budgets with what was posted', () => {
    const ledger = group();
    const budgets = new Budgets(ledger.chart, ledger.balances);
    budgets.set('acme-eu', '6100', '2026-01', 100_000);
    budgets.set('acme-eu', '4000', '2026-01', 500_000);
    post(ledger, 'acme-eu', '2026-01-06', '6100', '1100', 120_000);
    post(ledger, 'acme-eu', '2026-01-07', '1200', '4000', 300_000);
    expect(budgets.variance('acme-eu', '6100', '2026-01')).toMatchObject({ actual: 120_000, variance: 20_000, ratio: 0.2 });
    expect(budgets.variance('acme-eu', '4000', '2026-01')).toMatchObject({ actual: 300_000, variance: -200_000, ratio: -0.4 });
    expect(refusal(() => budgets.set('acme-eu', '1100', '2026-01', 5))).toBe('invalid_account');
  });
});

describe('the group', () => {
  it('consolidates each entity at its own closing rate', () => {
    const ledger = group();
    post(ledger, 'acme-eu', '2026-01-02', '1100', '3000', 1_000_000);
    post(ledger, 'acme-uk', '2026-01-02', '1100', '3000', 500_000);
    ledger.setRate('GBP', 'EUR', '2026-01-31', '1.15');
    const result = consolidate(ledger.entities, ledger.chart, ledger.balances, ledger.rates, ['acme-eu', 'acme-uk'], 'EUR', '2026-01-31');
    const row = (code: string): number | undefined => result.rows.find((candidate) => candidate.code === code)?.amount;
    expect(row('1100')).toBe(1_575_000);
    expect(row('3000')).toBe(-1_575_000);
    expect(result.translationDifference).toBe(0);
  });

  it('checks an intercompany receivable against the payable, in the receivable currency', () => {
    const ledger = group();
    ledger.addAccount('acme-eu', { code: '1250', name: 'Due from Acme UK', type: 'asset' });
    ledger.addAccount('acme-uk', { code: '2050', name: 'Due to Acme Europe', type: 'liability', currency: 'EUR' });
    post(ledger, 'acme-eu', '2026-01-10', '1250', '4100', 1_000_000);
    ledger.post({
      entityId: 'acme-uk',
      date: '2026-01-10',
      lines: [
        { account: '6000', debit: 870_000 },
        { account: '2050', credit: 1_000_000, functional: 870_000 },
      ],
    });
    const matcher = new IntercompanyMatcher(ledger.entities, ledger.chart, ledger.balances, ledger.rates);
    matcher.register({ receivableEntity: 'acme-eu', receivableAccount: '1250', payableEntity: 'acme-uk', payableAccount: '2050' });
    expect(matcher.check('2026-01-31')).toMatchObject([{ receivable: 1_000_000, payable: 1_000_000, agrees: true }]);
  });
});

describe('dates and amounts', () => {
  it('knows month ends, leap years and the turn of the year', () => {
    expect(lastDay('2028-02')).toBe('2028-02-29');
    expect(lastDay('2026-02')).toBe('2026-02-28');
    expect(nextPeriod('2026-12')).toBe('2027-01');
    expect(previousPeriod('2026-01')).toBe('2025-12');
    expect(refusal(() => parseDate('2026-02-30'))).toBe('invalid_date');
  });

  it('formats and parses amounts in each currency own digits', () => {
    expect(format(money(123_456_789, 'USD'))).toBe('1,234,567.89 USD');
    expect(format(money(-5, 'USD'))).toBe('-0.05 USD');
    expect(toDecimal(money(700, 'JPY'))).toBe('700');
    expect(parseDecimal('1,200.5', 'KWD')).toEqual({ amount: 1_200_500, currency: 'KWD' });
    expect(refusal(() => parseDecimal('1.5', 'JPY'))).toBe('invalid_amount');
  });
});
