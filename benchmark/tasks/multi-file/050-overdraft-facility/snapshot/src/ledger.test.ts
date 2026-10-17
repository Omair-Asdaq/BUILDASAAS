import { describe, expect, it } from 'vitest';

import { replay } from './account.js';
import { DAY, ManualClock } from './clock.js';
import { LedgerError } from './errors.js';
import { formatMinor } from './money.js';
import { describeReconciliation, reconcile } from './reconcile.js';
import { LedgerService } from './service.js';
import { renderStatement } from './statement.js';

const T0 = Date.UTC(2026, 2, 14, 9);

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

function ledger(): { service: LedgerService; clock: ManualClock } {
  const clock = new ManualClock(T0);
  return { service: new LedgerService({ clock }), clock };
}

describe('money', () => {
  it('shows minor units with two decimals', () => {
    expect([0, 5, 1234_50, -1_00].map(formatMinor)).toEqual(['0.00', '0.05', '1234.50', '-1.00']);
  });
});

describe('payments', () => {
  it('deposit and withdraw, never below zero', () => {
    const { service } = ledger();
    const id = service.open('Acme Ltd', 'EUR');
    service.deposit(id, 100_00, 'inv-7');
    expect(service.withdraw(id, 30_00, 'atm').balance).toBe(70_00);
    expect(refusal(() => service.withdraw(id, 70_01, 'too much'))).toBe('insufficient_funds');
    expect(service.balance(id)).toBe(70_00);
  });

  it('refuse an amount that is not a whole number of at least one minor unit', () => {
    const { service } = ledger();
    const id = service.open('Acme Ltd', 'EUR');
    for (const amount of [0, -5, 1.5]) {
      expect(refusal(() => service.deposit(id, amount, 'x'))).toBe('invalid_amount');
    }
  });

  it('transfer between two accounts in one currency', () => {
    const { service } = ledger();
    const a = service.open('Acme Ltd', 'EUR');
    const b = service.open('Beta GmbH', 'EUR');
    const c = service.open('Gamma Inc', 'USD');
    service.deposit(a, 50_00, 'seed');
    const transferId = service.transfer(a, b, 20_00);
    expect([service.balance(a), service.balance(b)]).toEqual([30_00, 20_00]);
    expect(service.store.load(b).at(-1)?.event).toMatchObject({ type: 'transferred_in', from: a, transferId });
    expect(refusal(() => service.transfer(a, c, 1_00))).toBe('currency_mismatch');
    expect(refusal(() => service.transfer(a, a, 1_00))).toBe('same_account');
    expect(refusal(() => service.transfer(a, b, 30_01))).toBe('insufficient_funds');
  });
});

describe('the life of an account', () => {
  it('cannot pay out while frozen, but can receive', () => {
    const { service } = ledger();
    const id = service.open('Acme Ltd', 'EUR');
    service.deposit(id, 10_00, 'seed');
    service.freeze(id, 'kyc review');
    expect(refusal(() => service.withdraw(id, 1_00, 'x'))).toBe('account_frozen');
    expect(service.deposit(id, 5_00, 'refund').balance).toBe(15_00);
    expect(refusal(() => service.freeze(id, 'again'))).toBe('already_frozen');
    service.unfreeze(id);
    expect(service.withdraw(id, 15_00, 'payout').balance).toBe(0);
  });

  it('closes only at a zero balance, and then does nothing', () => {
    const { service } = ledger();
    const id = service.open('Acme Ltd', 'EUR');
    service.deposit(id, 1_00, 'seed');
    expect(refusal(() => service.close(id))).toBe('balance_not_zero');
    service.withdraw(id, 1_00, 'empty');
    expect(service.close(id).status).toBe('closed');
    expect(refusal(() => service.deposit(id, 1_00, 'late'))).toBe('account_closed');
    expect(refusal(() => service.balance('acc_404'))).toBe('unknown_account');
  });

  it('is its events replayed', () => {
    const { service } = ledger();
    const id = service.open('Acme Ltd', 'EUR');
    service.deposit(id, 10_00, 'seed');
    service.freeze(id, 'review');
    const events = service.store.load(id).map((stored) => stored.event);
    expect(replay(id, events)).toMatchObject({ balance: 10_00, status: 'frozen', frozenReason: 'review', version: 3 });
    expect(replay(id, events.slice(0, 2))).toMatchObject({ balance: 10_00, status: 'open', version: 2 });
  });

  it('refuses a change made against an old version', () => {
    const { service } = ledger();
    const id = service.open('Acme Ltd', 'EUR');
    expect(refusal(() => service.store.append(id, [{ type: 'unfrozen', accountId: id, at: 0 }], 0))).toBe(
      'concurrent_change',
    );
  });
});

describe('views', () => {
  it('keep balances per account and totals per currency, and rebuild to the same', () => {
    const { service } = ledger();
    const a = service.open('Acme Ltd', 'EUR');
    const b = service.open('Beta GmbH', 'EUR');
    const c = service.open('Gamma Inc', 'USD');
    service.deposit(a, 40_00, 'seed');
    service.transfer(a, b, 15_00);
    service.deposit(c, 7_00, 'seed');
    expect(service.balanceRows().map((row) => [row.accountId, row.balance])).toEqual([
      [a, 25_00],
      [b, 15_00],
      [c, 7_00],
    ]);
    expect(service.totals()).toEqual({ EUR: 40_00, USD: 7_00 });
    const before = service.balanceRows();
    service.rebuild();
    expect(service.balanceRows()).toEqual(before);
  });

  it('reconcile against the streams, and name what does not match', () => {
    const { service } = ledger();
    const a = service.open('Acme Ltd', 'EUR');
    const b = service.open('Beta GmbH', 'EUR');
    service.deposit(a, 12_00, 'seed');
    service.transfer(a, b, 2_00);
    expect(reconcile(service.store, service.balanceRows())).toEqual({ accounts: 2, mismatches: [], orphans: [] });
    const [first, second] = service.balanceRows();
    if (first === undefined || second === undefined) {
      throw new Error('expected two rows');
    }
    const stale = [{ ...first, balance: 9_00 }, { ...second, accountId: 'acc_9' }];
    const result = reconcile(service.store, stale);
    expect(result.mismatches).toEqual([
      { accountId: a, expected: 10_00, actual: 9_00 },
      { accountId: b, expected: 2_00, actual: null },
    ]);
    expect(describeReconciliation(result).split('\n')).toEqual([
      '2 accounts, 2 mismatches, 1 orphans',
      `  ${a}: stream 1000, view 900`,
      `  ${b}: stream 200, view missing`,
      '  acc_9: in the view, with no stream',
    ]);
  });

  it('state the money that moved, with the running balance', () => {
    const { service, clock } = ledger();
    const a = service.open('Acme Ltd', 'EUR');
    const b = service.open('Beta GmbH', 'EUR');
    service.deposit(a, 100_00, 'inv-7');
    clock.advance(DAY);
    service.freeze(a, 'review');
    service.unfreeze(a);
    service.transfer(a, b, 25_50);
    expect(service.statement(a)).toMatchObject([
      { day: '2026-03-14', description: 'Deposit inv-7', amount: 100_00, balance: 100_00 },
      { day: '2026-03-15', description: `Transfer to ${b}`, amount: -25_50, balance: 74_50 },
    ]);
    expect(renderStatement(service.statement(a))).toBe(
      [
        '2026-03-14  Deposit inv-7                     100.00      100.00',
        `2026-03-15  ${`Transfer to ${b}`.padEnd(28)}      -25.50       74.50`,
      ].join('\n'),
    );
  });
});
