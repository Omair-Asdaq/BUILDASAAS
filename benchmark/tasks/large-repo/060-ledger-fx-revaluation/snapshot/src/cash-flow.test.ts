import { describe, expect, it } from 'vitest';

import { STANDARD_CHART } from './accounts/templates.js';
import { CloseChecklist } from './close/checklist.js';
import { searchEntries } from './journal/search.js';
import { cashFlow } from './reports/cash-flow.js';
import { LedgerService } from './service.js';

function books(): LedgerService {
  const ledger = new LedgerService();
  ledger.addEntity({ id: 'acme-eu', name: 'Acme Europe', functionalCurrency: 'EUR' });
  for (const input of STANDARD_CHART) {
    ledger.addAccount('acme-eu', input);
  }
  ledger.addAccount('acme-eu', { code: '1590', name: 'Accumulated depreciation', type: 'asset' });
  ledger.addAccount('acme-eu', { code: '6500', name: 'Depreciation', type: 'expense' });
  ledger.openPeriod('acme-eu', '2026-01');
  return ledger;
}

function post(ledger: LedgerService, date: string, debit: string, credit: string, amount: number, memo = ''): void {
  ledger.post({ entityId: 'acme-eu', date, memo, lines: [{ account: debit, debit: amount }, { account: credit, credit: amount }] });
}

describe('cash flow', () => {
  it('explains the change in cash by section, and reconciles', () => {
    const ledger = books();
    post(ledger, '2026-01-02', '1100', '3000', 1_000_000, 'Capital');
    post(ledger, '2026-01-03', '1100', '2500', 400_000, 'Loan drawn');
    post(ledger, '2026-01-04', '1500', '1100', 600_000, 'Machine bought');
    post(ledger, '2026-01-10', '1200', '4000', 300_000, 'Invoice');
    post(ledger, '2026-01-20', '1100', '1200', 200_000, 'Customer paid');
    post(ledger, '2026-01-25', '6500', '1590', 10_000, 'Depreciation');
    post(ledger, '2026-01-26', '6000', '2100', 50_000, 'Salaries accrued');
    const statement = cashFlow(ledger.chart, ledger.balances, ledger.journal, ledger.entities.get('acme-eu'), '2026-01-01', '2026-01-31', {
      cashAccounts: ['1000'],
      retainedEarnings: '3200',
    });
    expect(statement.netIncome).toBe(240_000);
    expect(statement.operating).toBe(200_000);
    expect(statement.investing).toBe(-600_000);
    expect(statement.financing).toBe(1_400_000);
    expect(statement.closingCash - statement.openingCash).toBe(1_000_000);
    expect(statement.reconciles).toBe(true);
  });
});

describe('search and checklist', () => {
  it('finds entries by text, account, amount and date', () => {
    const ledger = books();
    post(ledger, '2026-01-02', '1100', '3000', 1_000_000, 'Capital paid in');
    post(ledger, '2026-01-05', '6100', '1100', 80_000, 'Office rent January');
    post(ledger, '2026-01-09', '6100', '1100', 5_000, 'Rent deposit top-up');
    const found = (query: Parameters<typeof searchEntries>[2]): string[] =>
      searchEntries(ledger.journal, 'acme-eu', query).map((entry) => entry.memo);
    expect(found({ text: 'RENT' })).toEqual(['Office rent January', 'Rent deposit top-up']);
    expect(found({ account: '6100', minAmount: 10_000 })).toEqual(['Office rent January']);
    expect(found({ from: '2026-01-03', to: '2026-01-06' })).toEqual(['Office rent January']);
    expect(found({ kinds: ['reversal'] })).toEqual([]);
  });

  it('tracks the month-end checklist without ever blocking a close', () => {
    const ledger = books();
    const checklist = new CloseChecklist();
    checklist.complete('acme-eu', '2026-01', 'bank-reconciled', 'sam');
    checklist.complete('acme-eu', '2026-01', 'rates-loaded', 'sam');
    expect(checklist.outstanding('acme-eu', '2026-01')).toEqual(['accruals-posted', 'depreciation-run', 'reviewed']);
    expect(checklist.isComplete('acme-eu', '2026-01')).toBe(false);
    ledger.closePeriod('acme-eu', '2026-01');
    expect(ledger.periodStatus('acme-eu', '2026-01')).toBe('closed');
  });
});
