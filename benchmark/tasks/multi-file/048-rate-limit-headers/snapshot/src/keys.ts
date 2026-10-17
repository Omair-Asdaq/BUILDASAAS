import type { AccountStore } from './accounts.js';

interface KeyRecord {
  readonly accountId: string;
  revoked: boolean;
}

/** API keys: `gk_<account>_<n>`. A revoked key is kept, so it is known as revoked rather than unknown. */
export class ApiKeyStore {
  private readonly keys = new Map<string, KeyRecord>();
  private counter = 0;
  private readonly accounts: AccountStore;

  constructor(accounts: AccountStore) {
    this.accounts = accounts;
  }

  issue(accountId: string): string {
    this.accounts.get(accountId);
    this.counter += 1;
    const key = `gk_${accountId}_${String(this.counter)}`;
    this.keys.set(key, { accountId, revoked: false });
    return key;
  }

  revoke(key: string): boolean {
    const record = this.keys.get(key);
    if (record === undefined || record.revoked) {
      return false;
    }
    record.revoked = true;
    return true;
  }

  /** The account a key belongs to, or `null` when the key is unknown or revoked. */
  resolve(key: string): string | null {
    const record = this.keys.get(key);
    return record === undefined || record.revoked ? null : record.accountId;
  }

  keysOf(accountId: string): string[] {
    return [...this.keys.entries()]
      .filter(([, record]) => record.accountId === accountId && !record.revoked)
      .map(([key]) => key);
  }
}
