import type { StoredEvent } from './events.js';
import { balanceEffect } from './events.js';

export interface BalanceRow {
  readonly accountId: string;
  readonly owner: string;
  readonly currency: string;
  readonly balance: number;
  /** The overdraft limit: 0 without one. */
  readonly limit: number;
  readonly closed: boolean;
}

/** The balances view: one row per account, kept up to date from every event appended. */
export class BalancesProjection {
  private readonly rows = new Map<string, BalanceRow>();
  private position = 0;

  handle(stored: StoredEvent): void {
    if (stored.position <= this.position) {
      return;
    }
    this.position = stored.position;
    const { event } = stored;
    if (event.type === 'opened') {
      this.rows.set(event.accountId, {
        accountId: event.accountId,
        owner: event.owner,
        currency: event.currency,
        balance: 0,
        limit: 0,
        closed: false,
      });
      return;
    }
    const row = this.rows.get(event.accountId);
    if (row === undefined) {
      return;
    }
    if (event.type === 'closed') {
      this.rows.set(event.accountId, { ...row, closed: true });
      return;
    }
    if (event.type === 'overdraft_set') {
      this.rows.set(event.accountId, { ...row, limit: event.limit });
      return;
    }
    const effect = balanceEffect(event);
    if (effect !== 0) {
      this.rows.set(event.accountId, { ...row, balance: row.balance + effect });
    }
  }

  row(accountId: string): BalanceRow | undefined {
    return this.rows.get(accountId);
  }

  /** Every account, sorted by id. */
  all(): BalanceRow[] {
    return [...this.rows.values()].sort((a, b) => (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0));
  }

  /** The accounts whose balance is below zero, sorted by id. */
  overdrawn(): { accountId: string; balance: number; limit: number }[] {
    return this.all()
      .filter((row) => row.balance < 0)
      .map((row) => ({ accountId: row.accountId, balance: row.balance, limit: row.limit }));
  }

  /** What the open accounts hold, per currency. */
  totals(): Record<string, number> {
    const totals: Record<string, number> = {};
    for (const row of this.all()) {
      if (!row.closed) {
        totals[row.currency] = (totals[row.currency] ?? 0) + row.balance;
      }
    }
    return totals;
  }

  /** The last position this view has seen. */
  get seen(): number {
    return this.position;
  }
}
