import { replay, type AccountState } from './account.js';
import { systemClock, type Clock } from './clock.js';
import * as commands from './commands.js';
import type { LedgerEvent } from './events.js';
import { assertCurrency } from './money.js';
import { BalancesProjection, type BalanceRow } from './projections.js';
import { statementOf, type StatementLine } from './statement.js';
import { EventStore } from './store.js';

export interface LedgerServiceOptions {
  readonly clock?: Clock;
  readonly store?: EventStore;
}

/** The entry point: every command is checked against the replayed state and appended at its version. */
export class LedgerService {
  readonly store: EventStore;
  private balances = new BalancesProjection();
  private readonly clock: Clock;
  private accounts = 0;
  private transfers = 0;

  constructor(options: LedgerServiceOptions = {}) {
    this.clock = options.clock ?? systemClock;
    this.store = options.store ?? new EventStore();
    this.store.subscribe((stored) => this.balances.handle(stored));
  }

  open(owner: string, currency: string): string {
    assertCurrency(currency);
    this.accounts += 1;
    const id = `acc_${String(this.accounts)}`;
    this.store.append(id, [{ type: 'opened', accountId: id, at: this.clock.now(), owner, currency }], 0);
    return id;
  }

  deposit(accountId: string, amount: number, reference: string): AccountState {
    return this.run(accountId, (state) => commands.deposit(state, amount, reference, this.clock.now()));
  }

  withdraw(accountId: string, amount: number, reference: string): AccountState {
    return this.run(accountId, (state) => commands.withdraw(state, amount, reference, this.clock.now()));
  }

  transfer(fromId: string, toId: string, amount: number): string {
    const from = this.state(fromId);
    const to = this.state(toId);
    this.transfers += 1;
    const transferId = `tr_${String(this.transfers)}`;
    const events = commands.transfer(from, to, amount, transferId, this.clock.now());
    this.store.append(fromId, [events.out], from.version);
    this.store.append(toId, [events.in], to.version);
    return transferId;
  }

  /** How far below zero the account may go; 0 removes the facility. */
  setOverdraft(accountId: string, limit: number): AccountState {
    return this.run(accountId, (state) => commands.setOverdraft(state, limit, this.clock.now()));
  }

  /** What the account can pay out: its balance plus its overdraft limit. */
  available(accountId: string): number {
    const state = this.state(accountId);
    return state.balance + state.overdraftLimit;
  }

  freeze(accountId: string, reason: string): AccountState {
    return this.run(accountId, (state) => commands.freeze(state, reason, this.clock.now()));
  }

  unfreeze(accountId: string): AccountState {
    return this.run(accountId, (state) => commands.unfreeze(state, this.clock.now()));
  }

  close(accountId: string): AccountState {
    return this.run(accountId, (state) => commands.close(state, this.clock.now()));
  }

  /** An account's state: its stream replayed. */
  state(accountId: string): AccountState {
    const state = replay(
      accountId,
      this.store.load(accountId).map((stored) => stored.event),
    );
    commands.assertExists(state);
    return state;
  }

  balance(accountId: string): number {
    return this.state(accountId).balance;
  }

  statement(accountId: string): StatementLine[] {
    this.state(accountId);
    return statementOf(this.store.load(accountId));
  }

  /** The balances view. */
  balanceRows(): BalanceRow[] {
    return this.balances.all();
  }

  /** The accounts below zero, from the balances view. */
  overdrawnAccounts(): { accountId: string; balance: number; limit: number }[] {
    return this.balances.overdrawn();
  }

  totals(): Record<string, number> {
    return this.balances.totals();
  }

  /** Throws the balances view away and builds it again from every event in the store. */
  rebuild(): void {
    const fresh = new BalancesProjection();
    for (const stored of this.store.all()) {
      fresh.handle(stored);
    }
    this.balances = fresh;
  }

  private run(accountId: string, decide: (state: AccountState) => LedgerEvent[]): AccountState {
    const state = this.state(accountId);
    const events = decide(state);
    this.store.append(accountId, events, state.version);
    return this.state(accountId);
  }
}
