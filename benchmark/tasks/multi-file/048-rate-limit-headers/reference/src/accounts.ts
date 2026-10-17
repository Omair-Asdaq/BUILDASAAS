import { GatewayError } from './errors.js';
import { isTier, policyFor, type Tier } from './tiers.js';

export interface Account {
  readonly id: string;
  readonly name: string;
  readonly tier: Tier;
  readonly suspended: boolean;
  /** A contract limit in requests per minute that replaces the tier's, or `null`. */
  readonly limit: number | null;
}

export class AccountStore {
  private readonly accounts = new Map<string, Account>();

  add(id: string, name: string, tier: string): Account {
    if (this.accounts.has(id)) {
      throw new GatewayError('duplicate_account', `account '${id}' already exists`);
    }
    if (!isTier(tier)) {
      throw new GatewayError('invalid_tier', `'${tier}' is not a tier`);
    }
    const account = { id, name, tier, suspended: false, limit: null };
    this.accounts.set(id, account);
    return account;
  }

  get(id: string): Account {
    const account = this.accounts.get(id);
    if (account === undefined) {
      throw new GatewayError('unknown_account', `there is no account '${id}'`);
    }
    return account;
  }

  has(id: string): boolean {
    return this.accounts.has(id);
  }

  setTier(id: string, tier: string): Account {
    if (!isTier(tier)) {
      throw new GatewayError('invalid_tier', `'${tier}' is not a tier`);
    }
    return this.update(id, { tier });
  }

  /** A contract limit that replaces the tier's; `null` removes it. */
  setLimit(id: string, requestsPerMinute: number | null): Account {
    if (requestsPerMinute !== null && (!Number.isSafeInteger(requestsPerMinute) || requestsPerMinute < 1)) {
      throw new GatewayError('invalid_limit', `a limit is a whole number of at least 1, got ${String(requestsPerMinute)}`);
    }
    return this.update(id, { limit: requestsPerMinute });
  }

  /** The account's limit in requests per minute: its contract limit, or its tier's. */
  limitOf(id: string): number {
    const account = this.get(id);
    return account.limit ?? policyFor(account.tier).requestsPerMinute;
  }

  suspend(id: string): Account {
    return this.update(id, { suspended: true });
  }

  reinstate(id: string): Account {
    return this.update(id, { suspended: false });
  }

  private update(id: string, change: Partial<Omit<Account, 'id'>>): Account {
    const account = { ...this.get(id), ...change };
    this.accounts.set(id, account);
    return account;
  }
}
