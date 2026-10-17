// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { replay } from '../snapshot/src/account.js';
import { ManualClock } from '../snapshot/src/clock.js';
import { LedgerError } from '../snapshot/src/errors.js';
import { LedgerService } from '../snapshot/src/service.js';
import { renderStatement } from '../snapshot/src/statement.js';

const T0 = Date.UTC(2026, 2, 14, 9);

type Loose = LedgerService & {
  setOverdraft(accountId: string, limit: number): unknown;
  available(accountId: string): number;
  overdrawnAccounts(): { accountId: string; balance: number; limit: number }[];
};

function ledger(): Loose {
  return new LedgerService({ clock: new ManualClock(T0) }) as Loose;
}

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

describe('an overdraft', () => {
  it('lets a withdrawal take the balance down to minus the limit, and no further', () => {
    const service = ledger();
    const id = service.open('Acme Ltd', 'EUR');
    service.deposit(id, 20_00, 'seed');
    service.setOverdraft(id, 50_00);
    expect(service.available(id)).toBe(70_00);
    expect(service.withdraw(id, 60_00, 'rent').balance).toBe(-40_00);
    expect(service.available(id)).toBe(10_00);
    expect(refusal(() => service.withdraw(id, 10_01, 'more'))).toBe('insufficient_funds');
    expect(service.withdraw(id, 10_00, 'exactly').balance).toBe(-50_00);
    expect(service.available(id)).toBe(0);
  });

  it('lets a transfer out use it too', () => {
    const service = ledger();
    const a = service.open('Acme Ltd', 'EUR');
    const b = service.open('Beta GmbH', 'EUR');
    service.setOverdraft(a, 30_00);
    service.transfer(a, b, 30_00);
    expect([service.balance(a), service.balance(b)]).toEqual([-30_00, 30_00]);
    expect(refusal(() => service.transfer(a, b, 1))).toBe('insufficient_funds');
  });

  it('is recorded as an event, and the state is its events replayed', () => {
    const service = ledger();
    const id = service.open('Acme Ltd', 'EUR');
    service.setOverdraft(id, 25_00);
    const events = service.store.load(id).map((stored) => stored.event);
    expect(events.at(-1)).toEqual({ type: 'overdraft_set', accountId: id, at: T0, limit: 25_00 });
    expect(service.state(id)).toMatchObject({ overdraftLimit: 25_00, version: 2 });
    expect(replay(id, events)).toMatchObject({ overdraftLimit: 25_00 });
    expect(replay(id, events.slice(0, 1))).toMatchObject({ overdraftLimit: 0 });
    service.setOverdraft(id, 0);
    expect(service.state(id)).toMatchObject({ overdraftLimit: 0, version: 3 });
    expect(refusal(() => service.withdraw(id, 1, 'none left'))).toBe('insufficient_funds');
  });

  it('does not let a frozen account pay out, but its limit may change', () => {
    const service = ledger();
    const id = service.open('Acme Ltd', 'EUR');
    service.setOverdraft(id, 10_00);
    service.freeze(id, 'review');
    expect(refusal(() => service.withdraw(id, 1_00, 'x'))).toBe('account_frozen');
    service.setOverdraft(id, 20_00);
    expect(service.available(id)).toBe(20_00);
  });
});

describe('setting a limit', () => {
  it('is refused, recording nothing, when the limit is not a whole number of at least 0', () => {
    const service = ledger();
    const id = service.open('Acme Ltd', 'EUR');
    for (const limit of [-1, 2.5, Number.NaN]) {
      expect(refusal(() => service.setOverdraft(id, limit))).toBe('invalid_amount');
    }
    expect(service.store.load(id)).toHaveLength(1);
  });

  it('is refused below what the account is already overdrawn by, and for a closed account', () => {
    const service = ledger();
    const id = service.open('Acme Ltd', 'EUR');
    service.setOverdraft(id, 50_00);
    service.withdraw(id, 30_00, 'spend');
    expect(refusal(() => service.setOverdraft(id, 29_99))).toBe('limit_below_balance');
    expect(refusal(() => service.setOverdraft(id, 0))).toBe('limit_below_balance');
    service.setOverdraft(id, 30_00);
    expect(service.available(id)).toBe(0);
    service.deposit(id, 30_00, 'repay');
    service.setOverdraft(id, 0);
    service.close(id);
    expect(refusal(() => service.setOverdraft(id, 10_00))).toBe('account_closed');
    expect(refusal(() => service.setOverdraft('acc_404', 10_00))).toBe('unknown_account');
  });

  it('does not let an overdrawn account close', () => {
    const service = ledger();
    const id = service.open('Acme Ltd', 'EUR');
    service.setOverdraft(id, 10_00);
    service.withdraw(id, 5_00, 'spend');
    expect(refusal(() => service.close(id))).toBe('balance_not_zero');
  });
});

describe('the statement', () => {
  it('marks every line that leaves the balance below zero', () => {
    const service = ledger();
    const id = service.open('Acme Ltd', 'EUR');
    service.deposit(id, 10_00, 'seed');
    service.setOverdraft(id, 100_00);
    service.withdraw(id, 25_00, 'rent');
    service.deposit(id, 5_00, 'refund');
    service.deposit(id, 10_00, 'invoice');
    const lines = service.statement(id);
    expect(lines.map((line) => [line.description, line.balance, (line as unknown as { overdrawn: boolean }).overdrawn])).toEqual([
      ['Deposit seed', 10_00, false],
      ['Withdrawal rent', -15_00, true],
      ['Deposit refund', -10_00, true],
      ['Deposit invoice', 0, false],
    ]);
    expect(renderStatement(lines).split('\n')).toEqual([
      '2026-03-14  Deposit seed                       10.00       10.00',
      '2026-03-14  Withdrawal rent                   -25.00      -15.00  OD',
      '2026-03-14  Deposit refund                      5.00      -10.00  OD',
      '2026-03-14  Deposit invoice                    10.00        0.00',
    ]);
  });
});

describe('the balances view', () => {
  it('lists the overdrawn accounts, the same after a rebuild', () => {
    const service = ledger();
    const a = service.open('Acme Ltd', 'EUR');
    const b = service.open('Beta GmbH', 'EUR');
    const c = service.open('Gamma Inc', 'EUR');
    service.setOverdraft(a, 40_00);
    service.setOverdraft(c, 15_00);
    service.withdraw(a, 12_00, 'x');
    service.transfer(c, b, 15_00);
    service.setOverdraft(b, 5_00);
    expect(service.overdrawnAccounts()).toEqual([
      { accountId: a, balance: -12_00, limit: 40_00 },
      { accountId: c, balance: -15_00, limit: 15_00 },
    ]);
    service.rebuild();
    expect(service.overdrawnAccounts()).toEqual([
      { accountId: a, balance: -12_00, limit: 40_00 },
      { accountId: c, balance: -15_00, limit: 15_00 },
    ]);
    expect(service.totals()).toEqual({ EUR: -12_00 });
  });
});

describe('what already held still holds', () => {
  it('refuses to overdraw an account without a facility, and keeps the old rules', () => {
    const service = ledger();
    const a = service.open('Acme Ltd', 'EUR');
    const b = service.open('Beta GmbH', 'EUR');
    service.deposit(a, 10_00, 'seed');
    expect(refusal(() => service.withdraw(a, 10_01, 'x'))).toBe('insufficient_funds');
    expect(refusal(() => service.transfer(a, b, 10_01))).toBe('insufficient_funds');
    service.transfer(a, b, 10_00);
    expect(service.balanceRows().map((row) => row.balance)).toEqual([0, 10_00]);
    expect(service.statement(b).map((line) => [line.amount, line.balance])).toEqual([[10_00, 10_00]]);
  });
});
