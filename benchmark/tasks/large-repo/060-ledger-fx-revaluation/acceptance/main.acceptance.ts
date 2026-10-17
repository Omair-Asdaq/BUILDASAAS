// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { STANDARD_CHART } from '../snapshot/src/accounts/templates.js';
import { LedgerError } from '../snapshot/src/errors.js';
import { LedgerService } from '../snapshot/src/service.js';

type Options = ConstructorParameters<typeof LedgerService>[0];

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

const E = 'acme-eu';

/**
 * A EUR company: a USD bank (monetary), USD payables (monetary), JPY receivables (monetary), USD inventory in
 * transit (not monetary) and, unless told otherwise, the FX account 7900. January 2026 open.
 */
function books(options: { fxAccount?: string; withFx?: boolean } = {}): LedgerService {
  const ledger = new LedgerService(
    (options.fxAccount === undefined ? {} : { fxAccount: options.fxAccount }) as Options,
  );
  ledger.addEntity({ id: E, name: 'Acme Europe', functionalCurrency: 'EUR' });
  for (const input of STANDARD_CHART) {
    ledger.addAccount(E, input);
  }
  ledger.addAccount(E, { code: '1110', name: 'Bank USD', type: 'asset', currency: 'USD', parent: '1000' });
  ledger.addAccount(E, { code: '1210', name: 'Receivables JPY', type: 'asset', currency: 'JPY' });
  ledger.addAccount(E, { code: '1310', name: 'Inventory in transit USD', type: 'asset', currency: 'USD' });
  ledger.addAccount(E, { code: '2010', name: 'Payables USD', type: 'liability', currency: 'USD' });
  if (options.withFx !== false) {
    ledger.addAccount(E, { code: options.fxAccount ?? '7900', name: 'Unrealised FX gains and losses', type: 'income' });
  }
  ledger.openPeriod(E, '2026-01');
  return ledger;
}

/** 100,000 USD cents into the bank on 2 January at 0.90: carried at 90,000 EUR cents. */
function fundBank(ledger: LedgerService, date = '2026-01-02'): void {
  ledger.setRate('USD', 'EUR', date, '0.90');
  ledger.post({ entityId: E, date, lines: [{ account: '1110', debit: 100_000 }, { account: '3000', credit: 90_000 }] });
}

function kinds(ledger: LedgerService): string[] {
  return ledger.entries(E).map((entry) => entry.kind);
}

function ofKind(ledger: LedgerService, kind: string) {
  return ledger.entries(E).filter((entry) => entry.kind === kind);
}

const fn = (ledger: LedgerService, code: string, asOf?: string): number => ledger.balance(E, code, asOf).functional.amount;

describe('what a close revalues', () => {
  it('revalues a foreign-currency bank balance at the closing rate, as one entry dated the last day', () => {
    const ledger = books();
    fundBank(ledger);
    ledger.setRate('USD', 'EUR', '2026-01-31', '0.95');
    ledger.closePeriod(E, '2026-01');

    const [revaluation] = ofKind(ledger, 'revaluation');
    expect(ofKind(ledger, 'revaluation')).toHaveLength(1);
    expect(revaluation?.date).toBe('2026-01-31');
    expect(revaluation?.lines.map((line) => [line.account, line.side, line.amount, line.functional])).toEqual([
      ['1110', 'debit', { amount: 0, currency: 'USD' }, { amount: 5_000, currency: 'EUR' }],
      ['7900', 'credit', { amount: 5_000, currency: 'EUR' }, { amount: 5_000, currency: 'EUR' }],
    ]);
    expect(ledger.balance(E, '1110').amount.amount).toBe(100_000);
    expect(fn(ledger, '1110', '2026-01-31')).toBe(95_000);
    expect(fn(ledger, '7900', '2026-01-31')).toBe(-5_000);
  });

  it('books a fall in the rate as a credit on the account and a debit on the FX account', () => {
    const ledger = books();
    fundBank(ledger);
    ledger.setRate('USD', 'EUR', '2026-01-31', '0.85');
    ledger.closePeriod(E, '2026-01');
    const [revaluation] = ofKind(ledger, 'revaluation');
    expect(revaluation?.lines.map((line) => [line.account, line.side, line.functional.amount])).toEqual([
      ['1110', 'credit', 5_000],
      ['7900', 'debit', 5_000],
    ]);
    expect(fn(ledger, '1110', '2026-01-31')).toBe(85_000);
  });

  it('revalues a foreign-currency liability: a stronger currency is a loss', () => {
    const ledger = books();
    ledger.setRate('USD', 'EUR', '2026-01-05', '0.90');
    ledger.post({ entityId: E, date: '2026-01-05', lines: [{ account: '6100', debit: 45_000 }, { account: '2010', credit: 50_000 }] });
    ledger.setRate('USD', 'EUR', '2026-01-31', '0.95');
    ledger.closePeriod(E, '2026-01');
    const [revaluation] = ofKind(ledger, 'revaluation');
    expect(revaluation?.lines.map((line) => [line.account, line.side, line.functional.amount])).toEqual([
      ['2010', 'credit', 2_500],
      ['7900', 'debit', 2_500],
    ]);
    expect(fn(ledger, '2010', '2026-01-31')).toBe(-47_500);
  });

  it('posts every account of the close in one entry, with one FX line for the net', () => {
    const ledger = books();
    fundBank(ledger);
    ledger.post({ entityId: E, date: '2026-01-05', lines: [{ account: '6100', debit: 45_000 }, { account: '2010', credit: 50_000 }] });
    ledger.setRate('USD', 'EUR', '2026-01-31', '0.95');
    ledger.closePeriod(E, '2026-01');
    expect(ofKind(ledger, 'revaluation')).toHaveLength(1);
    const [revaluation] = ofKind(ledger, 'revaluation');
    expect(revaluation?.lines.map((line) => [line.account, line.side, line.functional.amount])).toEqual([
      ['1110', 'debit', 5_000],
      ['2010', 'credit', 2_500],
      ['7900', 'credit', 2_500],
    ]);
  });

  it('rounds each account to the functional minor unit, half to even', () => {
    const ledger = books();
    ledger.setRate('JPY', 'EUR', '2026-01-02', '0.006');
    ledger.post({ entityId: E, date: '2026-01-02', lines: [{ account: '1210', debit: 300 }, { account: '4000', credit: 180 }] });
    ledger.setRate('JPY', 'EUR', '2026-01-31', '0.00615');
    ledger.closePeriod(E, '2026-01');
    expect(fn(ledger, '1210', '2026-01-31')).toBe(184);
    const [revaluation] = ofKind(ledger, 'revaluation');
    expect(revaluation?.lines[0]?.functional.amount).toBe(4);
  });

  it('never revalues a non-monetary account or one in the functional currency', () => {
    const ledger = books();
    ledger.setRate('USD', 'EUR', '2026-01-02', '0.90');
    ledger.post({ entityId: E, date: '2026-01-02', lines: [{ account: '1310', debit: 10_000 }, { account: '3000', credit: 9_000 }] });
    ledger.post({ entityId: E, date: '2026-01-03', lines: [{ account: '1100', debit: 7_000 }, { account: '3000', credit: 7_000 }] });
    ledger.setRate('USD', 'EUR', '2026-01-31', '0.95');
    ledger.closePeriod(E, '2026-01');
    expect(ofKind(ledger, 'revaluation')).toHaveLength(0);
    expect(fn(ledger, '1310')).toBe(9_000);
    expect(ledger.events({ type: 'period.revalued' })).toHaveLength(0);
  });

  it('uses the latest rate on or before the last day, never a later one', () => {
    const ledger = books();
    fundBank(ledger);
    ledger.setRate('USD', 'EUR', '2026-01-29', '0.94');
    ledger.setRate('USD', 'EUR', '2026-02-01', '0.99');
    ledger.closePeriod(E, '2026-01');
    expect(fn(ledger, '1110', '2026-01-31')).toBe(94_000);
  });

  it('posts nothing when no balance moved', () => {
    const ledger = books();
    fundBank(ledger);
    ledger.setRate('USD', 'EUR', '2026-01-31', '0.90');
    ledger.openPeriod(E, '2026-02');
    ledger.closePeriod(E, '2026-01');
    expect(kinds(ledger)).toEqual(['standard']);
    expect(ledger.events({ type: 'period.revalued' })).toHaveLength(0);
  });
});

describe('the FX account and refusals', () => {
  it('takes the FX account from the fxAccount option', () => {
    const ledger = books({ fxAccount: '7950' });
    fundBank(ledger);
    ledger.setRate('USD', 'EUR', '2026-01-31', '0.95');
    ledger.closePeriod(E, '2026-01');
    expect(fn(ledger, '7950')).toBe(-5_000);
  });

  it('refuses a close that needs a revaluation when the FX account is missing, and changes nothing', () => {
    const ledger = books({ withFx: false });
    fundBank(ledger);
    ledger.setRate('USD', 'EUR', '2026-01-31', '0.95');
    expect(refusal(() => ledger.closePeriod(E, '2026-01'))).toBe('unknown_account');
    expect(ledger.periodStatus(E, '2026-01')).toBe('open');
    expect(kinds(ledger)).toEqual(['standard']);
    expect(ledger.events({ type: 'period.closed' })).toHaveLength(0);
  });

  it('refuses a close whose rate is missing, and changes nothing', () => {
    const ledger = books();
    ledger.post({ entityId: E, date: '2026-01-02', lines: [{ account: '1110', debit: 100_000, functional: 90_000 }, { account: '3000', credit: 90_000 }] });
    expect(refusal(() => ledger.closePeriod(E, '2026-01'))).toBe('missing_rate');
    expect(ledger.periodStatus(E, '2026-01')).toBe('open');
    expect(kinds(ledger)).toEqual(['standard']);
    expect(ledger.events({ type: 'period.closed' })).toHaveLength(0);
    expect(ledger.events({ type: 'period.revalued' })).toHaveLength(0);
  });
});

describe('the reversal in the next period', () => {
  it('is posted at once on the first day of the next period when it is open', () => {
    const ledger = books();
    fundBank(ledger);
    ledger.setRate('USD', 'EUR', '2026-01-31', '0.95');
    ledger.openPeriod(E, '2026-02');
    ledger.closePeriod(E, '2026-01');
    const [reversal] = ofKind(ledger, 'revaluation-reversal');
    expect(reversal?.date).toBe('2026-02-01');
    expect(reversal?.lines.map((line) => [line.account, line.side, line.functional.amount])).toEqual([
      ['1110', 'credit', 5_000],
      ['7900', 'debit', 5_000],
    ]);
    expect(fn(ledger, '1110', '2026-01-31')).toBe(95_000);
    expect(fn(ledger, '1110', '2026-02-01')).toBe(90_000);
  });

  it('waits until the next period is opened', () => {
    const ledger = books();
    fundBank(ledger);
    ledger.setRate('USD', 'EUR', '2026-01-31', '0.95');
    ledger.closePeriod(E, '2026-01');
    expect(ofKind(ledger, 'revaluation-reversal')).toHaveLength(0);
    ledger.openPeriod(E, '2026-02');
    expect(ofKind(ledger, 'revaluation-reversal').map((entry) => entry.date)).toEqual(['2026-02-01']);
    expect(fn(ledger, '1110', '2026-02-01')).toBe(90_000);
  });

  it('lets the next close revalue from the carrying amount', () => {
    const ledger = books();
    fundBank(ledger);
    ledger.setRate('USD', 'EUR', '2026-01-31', '0.95');
    ledger.openPeriod(E, '2026-02');
    ledger.closePeriod(E, '2026-01');
    ledger.setRate('USD', 'EUR', '2026-02-28', '0.97');
    ledger.closePeriod(E, '2026-02');
    const february = ofKind(ledger, 'revaluation').find((entry) => entry.date === '2026-02-28');
    expect(february?.lines[0]?.functional.amount).toBe(7_000);
    expect(fn(ledger, '1110', '2026-02-28')).toBe(97_000);
  });
});

describe('year end, reopening and the audit trail', () => {
  it('posts the revaluation before the year-end closing entry, so the FX result reaches retained earnings', () => {
    const ledger = books();
    ledger.openPeriod(E, '2026-12');
    ledger.setRate('USD', 'EUR', '2026-12-01', '0.90');
    ledger.post({ entityId: E, date: '2026-12-01', lines: [{ account: '1110', debit: 100_000 }, { account: '3000', credit: 90_000 }] });
    ledger.post({ entityId: E, date: '2026-12-02', lines: [{ account: '1100', debit: 50_000 }, { account: '4000', credit: 50_000 }] });
    ledger.setRate('USD', 'EUR', '2026-12-31', '0.95');
    ledger.closePeriod(E, '2026-01');
    const result = ledger.closePeriod(E, '2026-12');
    const revaluation = ofKind(ledger, 'revaluation')[0];
    const closing = ledger.entry(result.closingEntry ?? '');
    expect(revaluation !== undefined && revaluation.seq < closing.seq).toBe(true);
    expect(fn(ledger, '7900')).toBe(0);
    expect(fn(ledger, '4000')).toBe(0);
    expect(fn(ledger, '3200')).toBe(-55_000);
    expect(ledger.incomeStatement(E, '2026-12-01', '2026-12-31').netIncome).toBe(55_000);
  });

  it('undoes the revaluation and its reversal when the period is reopened, and revalues afresh on the next close', () => {
    const ledger = books();
    fundBank(ledger);
    ledger.setRate('USD', 'EUR', '2026-01-31', '0.95');
    ledger.openPeriod(E, '2026-02');
    ledger.closePeriod(E, '2026-01');
    const revaluationId = ofKind(ledger, 'revaluation')[0]?.id;
    const reversalId = ofKind(ledger, 'revaluation-reversal')[0]?.id;

    ledger.reopenPeriod(E, '2026-01');
    const reversals = ofKind(ledger, 'reversal');
    expect(reversals.map((entry) => [entry.reverses, entry.date])).toEqual([
      [revaluationId, '2026-01-31'],
      [reversalId, '2026-02-01'],
    ]);
    expect(fn(ledger, '1110', '2026-01-31')).toBe(90_000);
    expect(fn(ledger, '1110', '2026-02-01')).toBe(90_000);
    expect(fn(ledger, '7900')).toBe(0);

    ledger.setRate('USD', 'EUR', '2026-01-31', '0.96');
    ledger.closePeriod(E, '2026-01');
    expect(fn(ledger, '1110', '2026-01-31')).toBe(96_000);
    expect(fn(ledger, '1110', '2026-02-01')).toBe(90_000);
    expect(ofKind(ledger, 'revaluation')).toHaveLength(2);
  });

  it('drops a reversal still waiting when the period is reopened', () => {
    const ledger = books();
    fundBank(ledger);
    ledger.setRate('USD', 'EUR', '2026-01-31', '0.95');
    ledger.closePeriod(E, '2026-01');
    ledger.reopenPeriod(E, '2026-01');
    ledger.openPeriod(E, '2026-02');
    expect(ofKind(ledger, 'revaluation-reversal')).toHaveLength(0);
    expect(fn(ledger, '1110', '2026-02-01')).toBe(90_000);
  });

  it('records period.revalued, with the count and the net, before period.closed', () => {
    const ledger = books();
    fundBank(ledger);
    ledger.post({ entityId: E, date: '2026-01-05', lines: [{ account: '6100', debit: 45_000 }, { account: '2010', credit: 50_000 }] });
    ledger.setRate('USD', 'EUR', '2026-01-31', '0.95');
    ledger.closePeriod(E, '2026-01');
    const types = ledger.events({ entityId: E }).map((event) => event.type);
    expect(types.indexOf('period.revalued')).toBeGreaterThan(-1);
    expect(types.indexOf('period.revalued')).toBeLessThan(types.indexOf('period.closed'));
    expect(ledger.events({ type: 'period.revalued' })[0]?.detail).toEqual({ period: '2026-01', accounts: 2, net: -2_500 });
  });

  it('keeps the trial balance, the balance sheet and the income statement consistent', () => {
    const ledger = books();
    fundBank(ledger);
    ledger.setRate('USD', 'EUR', '2026-01-31', '0.95');
    ledger.closePeriod(E, '2026-01');
    expect(ledger.trialBalance(E, '2026-01-31').balanced).toBe(true);
    expect(ledger.balanceSheet(E, '2026-01-31').balanced).toBe(true);
    const statement = ledger.incomeStatement(E, '2026-01-01', '2026-01-31');
    expect(statement.income.find((line) => line.code === '7900')?.amount).toBe(5_000);
  });

  it('closes books without foreign balances exactly as before', () => {
    const ledger = books();
    ledger.post({ entityId: E, date: '2026-01-02', lines: [{ account: '1100', debit: 5_000 }, { account: '3000', credit: 5_000 }] });
    expect(ledger.closePeriod(E, '2026-01')).toEqual({ entityId: E, period: '2026-01', closingEntry: null });
    expect(ledger.events({ type: 'period.closed' })[0]?.detail).toEqual({ period: '2026-01', closingEntry: null });
    expect(kinds(ledger)).toEqual(['standard']);
  });
});
