import { GatewayError } from './errors.js';
import { isTier, type Tier } from './tiers.js';

export interface Account {
  readonly id: string;
  readonly name: string;
  readonly tier: Tier;
  readonly suspended: boolean;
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
    const account = { id, name, tier, suspended: false };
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
