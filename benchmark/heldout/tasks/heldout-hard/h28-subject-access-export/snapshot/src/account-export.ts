import { profileOf } from './accounts.js';
import type { AccountStore } from './accounts.js';
import type { OrderStore } from './orders.js';

/** The settings page's "Download my data": the profile and the orders, as JSON text. */
export function exportAccount(userId: string, sources: { accounts: AccountStore; orders: OrderStore }): string {
  const profile = profileOf(sources.accounts.get(userId));
  const orders = sources.orders.forUser(userId).map((order) => ({
    id: order.id,
    items: order.items,
    totalCents: order.totalCents,
    shipTo: order.shipTo,
    gift: order.giftFor !== null,
    placedAt: order.placedAt,
  }));
  return JSON.stringify({ profile, orders }, null, 2);
}
