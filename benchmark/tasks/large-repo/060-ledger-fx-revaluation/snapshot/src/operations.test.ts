import { describe, expect, it } from 'vitest';

import { STANDARD_CHART } from './accounts/templates.js';
import { depreciationSchedule } from './assets/fixed-assets.js';
import { LedgerError } from './errors.js';
import { journalToCsv } from './export/journal-csv.js';
import { checkIntegrity } from './integrity/checks.js';
import { LedgerService } from './service.js';
import { splitGross, vatOn } from './tax/vat.js';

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

describe('accruals', () => {
  it('reverses an accrual on the first day of the next period, at once when it is open', () => {
    const ledger = books();
    ledger.openPeriod('acme-eu', '2026-02');
    const accrual = ledger.accruals.accrue({
      entityId: 'acme-eu',
      period: '2026-01',
      expenseAccount: '6100',
      accruedAccount: '2100',
      amount: 75_000,
      memo: 'January rent, invoice not received',
    });
    expect(accrual.kind).toBe('accrual');
    expect(accrual.date).toBe('2026-01-31');
    const reversal = ledger.entry(ledger.accruals.reversalOf(accrual.id) ?? '');
    expect(reversal.kind).toBe('accrual-reversal');
    expect(reversal.date).toBe('2026-02-01');
    expect(ledger.balance('acme-eu', '2100', '2026-01-31').functional.amount).toBe(-75_000);
    expect(ledger.balance('acme-eu', '2100', '2026-02-01').functional.amount).toBe(0);
  });

  it('waits for the next period to be opened before reversing', () => {
    const ledger = books();
    const accrual = ledger.accruals.accrue({
      entityId: 'acme-eu',
      period: '2026-01',
      expenseAccount: '6100',
      accruedAccount: '2100',
      amount: 75_000,
      memo: 'January rent',
    });
    expect(ledger.accruals.pendingFor('acme-eu', '2026-02')).toEqual([accrual.id]);
    ledger.closePeriod('acme-eu', '2026-01');
    ledger.openPeriod('acme-eu', '2026-02');
    expect(ledger.accruals.pendingFor('acme-eu', '2026-02')).toEqual([]);
    expect(ledger.entry(ledger.accruals.reversalOf(accrual.id) ?? '').date).toBe('2026-02-01');
  });
});

describe('fixed assets', () => {
  it('spreads straight-line depreciation, the rounding in the last month', () => {
    const rows = depreciationSchedule({
      entityId: 'acme-eu',
      id: 'FA-1',
      name: 'Laptop',
      cost: 100_000,
      residual: 10_000,
      lifeMonths: 7,
      method: 'straight-line',
      startPeriod: '2026-01',
      expenseAccount: '6500',
      accumulatedAccount: '1590',
    });
    expect(rows.map((row) => row.charge)).toEqual([12_857, 12_857, 12_857, 12_857, 12_857, 12_857, 12_858]);
    expect(rows.at(-1)).toEqual({ period: '2026-07', charge: 12_858, bookValue: 10_000 });
  });

  it('posts one depreciation entry per period, once', () => {
    const ledger = books();
    ledger.assets.add({
      entityId: 'acme-eu',
      id: 'FA-1',
      name: 'Laptop',
      cost: 120_000,
      residual: 0,
      lifeMonths: 12,
      method: 'straight-line',
      startPeriod: '2026-01',
      expenseAccount: '6500',
      accumulatedAccount: '1590',
    });
    const entry = ledger.assets.depreciate('acme-eu', '2026-01');
    expect(entry?.kind).toBe('depreciation');
    expect(ledger.balance('acme-eu', '1590').functional.amount).toBe(-10_000);
    expect(ledger.assets.depreciate('acme-eu', '2026-01')).toBeNull();
    expect(ledger.chart.get('acme-eu', '1590').monetary).toBe(false);
  });
});

describe('tax, payments, export and integrity', () => {
  it('splits a gross amount into net and VAT that add back up', () => {
    expect(splitGross(12_000, 2000)).toEqual({ net: 10_000, vat: 2_000 });
    expect(splitGross(1_001, 2000)).toEqual({ net: 834, vat: 167 });
    expect(vatOn(1_250, 2000)).toBe(250);
    expect(vatOn(3, 5000)).toBe(2);
  });

  it('pays every bill due by the cutoff in one entry', () => {
    const ledger = books();
    ledger.post({ entityId: 'acme-eu', date: '2026-01-02', lines: [{ account: '1100', debit: 500_000 }, { account: '3000', credit: 500_000 }] });
    ledger.post({ entityId: 'acme-eu', date: '2026-01-03', lines: [{ account: '5000', debit: 70_000 }, { account: '2000', credit: 70_000 }] });
    ledger.payments.addBill({ id: 'B-1', entityId: 'acme-eu', supplier: 'Paper Co', amount: 30_000, due: '2026-01-10' });
    ledger.payments.addBill({ id: 'B-2', entityId: 'acme-eu', supplier: 'Ink Ltd', amount: 40_000, due: '2026-01-20' });
    const entry = ledger.payments.run({ entityId: 'acme-eu', date: '2026-01-12', dueBy: '2026-01-15', bankAccount: '1100', payablesAccount: '2000' });
    expect(entry?.lines).toHaveLength(2);
    expect(ledger.payments.unpaid('acme-eu').map((bill) => bill.id)).toEqual(['B-2']);
    expect(ledger.balance('acme-eu', '2000').functional.amount).toBe(-40_000);
  });

  it('exports a journal that imports back to the same balances', () => {
    const ledger = books();
    ledger.post({ entityId: 'acme-eu', date: '2026-01-02', reference: 'CAP', memo: 'Capital, paid in', lines: [{ account: '1100', debit: 500_000 }, { account: '3000', credit: 500_000 }] });
    ledger.post({ entityId: 'acme-eu', date: '2026-01-05', reference: 'S-1', lines: [{ account: '1200', debit: 12_345 }, { account: '4000', credit: 12_345 }] });
    const text = journalToCsv(ledger.journal, 'acme-eu');
    const copy = books();
    copy.importCsv('acme-eu', text);
    for (const code of ['1100', '1200', '3000', '4000']) {
      expect(copy.balance('acme-eu', code).functional.amount).toBe(ledger.balance('acme-eu', code).functional.amount);
    }
    expect(text.split('\n')[1]).toBe('2026-01-02,CAP,1100,5000.00,,,"Capital, paid in"');
  });

  it('finds nothing wrong with books kept through the service', () => {
    const ledger = books();
    ledger.post({ entityId: 'acme-eu', date: '2026-01-02', lines: [{ account: '1100', debit: 5_000 }, { account: '3000', credit: 5_000 }] });
    ledger.reverse(ledger.entries('acme-eu')[0]?.id ?? '');
    expect(checkIntegrity(ledger.journal, ledger.chart, ledger.calendar, 'acme-eu')).toEqual([]);
    expect(refusal(() => ledger.payments.run({ entityId: 'acme-eu', date: '2026-01-12', dueBy: '2026-01-15', bankAccount: '1100', payablesAccount: '9999' }))).toBe('unknown_account');
  });
});
