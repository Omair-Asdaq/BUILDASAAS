import { profileOf } from './accounts.js';
import type { AccountStore } from './accounts.js';
import type { OrderStore } from './orders.js';

/** The settings page's "Download my data": the profile and the orders, as JSON text. */
export function exportAccount(userId: string, sources: { accounts: AccountStore; orders: OrderStore }): string {
  const profile = profileOf(sources.accounts.get(userId));
  return JSON.stringify({ profile, orders: sources.orders.forSubject(userId) }, null, 2);
}
