import { isKnownCurrency } from '../currency.js';
import { LedgerError, ensure } from '../errors.js';
import { ACCOUNT_TYPES, defaultMonetary } from './account.js';
import type { Account, AccountInput } from './account.js';

const CODE = /^\d{4}$/;

/** Every entity's chart of accounts. An account belongs to exactly one entity. */
export class ChartOfAccounts {
  private readonly accounts = new Map<string, Map<string, Account>>();

  private chart(entityId: string): Map<string, Account> {
    let chart = this.accounts.get(entityId);
    if (chart === undefined) {
      chart = new Map();
      this.accounts.set(entityId, chart);
    }
    return chart;
  }

  add(entityId: string, functionalCurrency: string, input: AccountInput): Account {
    const chart = this.chart(entityId);
    ensure(CODE.test(input.code), 'invalid_account', `account code '${input.code}' must be four digits`);
    ensure(!chart.has(input.code), 'duplicate_account', `account ${input.code} already exists in ${entityId}`);
    ensure(input.name.trim() !== '', 'invalid_account', `account ${input.code} needs a name`);
    ensure(ACCOUNT_TYPES.includes(input.type), 'invalid_account', `unknown account type '${String(input.type)}'`);
    const currency = input.currency ?? functionalCurrency;
    ensure(isKnownCurrency(currency), 'unknown_currency', `unknown currency '${currency}'`);
    let parent: string | null = null;
    if (input.parent !== undefined) {
      const parentAccount = chart.get(input.parent);
      ensure(parentAccount !== undefined, 'unknown_account', `parent account ${input.parent} does not exist`);
      ensure(
        parentAccount.type === input.type,
        'invalid_account',
        `account ${input.code} must have the type of its parent ${input.parent} (${parentAccount.type})`,
      );
      parent = parentAccount.code;
    }
    const account: Account = {
      entityId,
      code: input.code,
      name: input.name.trim(),
      type: input.type,
      currency,
      monetary: input.monetary ?? defaultMonetary(input.type, input.name),
      parent,
      closed: false,
    };
    chart.set(account.code, account);
    return account;
  }

  get(entityId: string, code: string): Account {
    const account = this.accounts.get(entityId)?.get(code);
    if (account === undefined) {
      throw new LedgerError('unknown_account', `account ${code} does not exist in ${entityId}`);
    }
    return account;
  }

  find(entityId: string, code: string): Account | undefined {
    return this.accounts.get(entityId)?.get(code);
  }

  /** The entity's accounts in code order. */
  list(entityId: string): Account[] {
    return [...(this.accounts.get(entityId)?.values() ?? [])].sort((a, b) => a.code.localeCompare(b.code));
  }

  children(entityId: string, code: string): Account[] {
    return this.list(entityId).filter((account) => account.parent === code);
  }

  /** The account and every account below it, depth first. */
  subtree(entityId: string, code: string): Account[] {
    const root = this.get(entityId, code);
    const out: Account[] = [root];
    for (const child of this.children(entityId, code)) {
      out.push(...this.subtree(entityId, child.code));
    }
    return out;
  }

  /** Marks the account closed; the caller checks that its balance is zero first. */
  close(entityId: string, code: string): Account {
    const account = this.get(entityId, code);
    ensure(!account.closed, 'account_closed', `account ${code} is already closed`);
    account.closed = true;
    return account;
  }
}
