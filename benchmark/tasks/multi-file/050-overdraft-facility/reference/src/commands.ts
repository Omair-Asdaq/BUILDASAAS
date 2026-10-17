import type { AccountState } from './account.js';
import { LedgerError } from './errors.js';
import type { LedgerEvent } from './events.js';
import { assertAmount } from './money.js';

export function assertExists(state: AccountState): void {
  if (!state.exists) {
    throw new LedgerError('unknown_account', `there is no account '${state.id}'`);
  }
}

export function assertNotClosed(state: AccountState): void {
  assertExists(state);
  if (state.status === 'closed') {
    throw new LedgerError('account_closed', `account ${state.id} is closed`);
  }
}

/** An account that may pay out: it exists, is not closed and is not frozen. */
export function assertCanPay(state: AccountState): void {
  assertNotClosed(state);
  if (state.status === 'frozen') {
    throw new LedgerError('account_frozen', `account ${state.id} is frozen: ${String(state.frozenReason)}`);
  }
}

/** A payment out of `amount` leaves the balance at or above minus the account's overdraft limit. */
export function assertCovers(state: AccountState, amount: number): void {
  if (state.balance - amount < -state.overdraftLimit) {
    throw new LedgerError(
      'insufficient_funds',
      `account ${state.id} has ${String(state.balance + state.overdraftLimit)} available, which does not cover ${String(amount)}`,
    );
  }
}

export function deposit(state: AccountState, amount: number, reference: string, at: number): LedgerEvent[] {
  assertNotClosed(state);
  assertAmount(amount);
  return [{ type: 'deposited', accountId: state.id, at, amount, reference }];
}

export function withdraw(state: AccountState, amount: number, reference: string, at: number): LedgerEvent[] {
  assertCanPay(state);
  assertAmount(amount);
  assertCovers(state, amount);
  return [{ type: 'withdrew', accountId: state.id, at, amount, reference }];
}

/** The two events of a transfer: out of the payer's stream, into the payee's. */
export function transfer(
  from: AccountState,
  to: AccountState,
  amount: number,
  transferId: string,
  at: number,
): { out: LedgerEvent; in: LedgerEvent } {
  if (from.id === to.id) {
    throw new LedgerError('same_account', 'a transfer needs two different accounts');
  }
  assertCanPay(from);
  assertNotClosed(to);
  assertAmount(amount);
  if (from.currency !== to.currency) {
    throw new LedgerError('currency_mismatch', `cannot transfer ${from.currency} into a ${to.currency} account`);
  }
  assertCovers(from, amount);
  return {
    out: { type: 'transferred_out', accountId: from.id, at, amount, to: to.id, transferId },
    in: { type: 'transferred_in', accountId: to.id, at, amount, from: from.id, transferId },
  };
}

/** A new overdraft limit: a whole number of at least 0, and at least what the account is overdrawn by. */
export function setOverdraft(state: AccountState, limit: number, at: number): LedgerEvent[] {
  assertNotClosed(state);
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new LedgerError('invalid_amount', `a limit is a whole number of minor units of at least 0, got ${String(limit)}`);
  }
  if (state.balance < -limit) {
    throw new LedgerError(
      'limit_below_balance',
      `account ${state.id} is overdrawn by ${String(-state.balance)}, more than a limit of ${String(limit)}`,
    );
  }
  return [{ type: 'overdraft_set', accountId: state.id, at, limit }];
}

export function freeze(state: AccountState, reason: string, at: number): LedgerEvent[] {
  assertNotClosed(state);
  if (state.status === 'frozen') {
    throw new LedgerError('already_frozen', `account ${state.id} is already frozen`);
  }
  return [{ type: 'frozen', accountId: state.id, at, reason }];
}

export function unfreeze(state: AccountState, at: number): LedgerEvent[] {
  assertNotClosed(state);
  if (state.status !== 'frozen') {
    throw new LedgerError('not_frozen', `account ${state.id} is not frozen`);
  }
  return [{ type: 'unfrozen', accountId: state.id, at }];
}

export function close(state: AccountState, at: number): LedgerEvent[] {
  assertNotClosed(state);
  if (state.balance !== 0) {
    throw new LedgerError('balance_not_zero', `account ${state.id} holds ${String(state.balance)}; empty it first`);
  }
  return [{ type: 'closed', accountId: state.id, at }];
}
