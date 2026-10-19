import type { AccountStore } from './accounts.js';
import { ServiceError } from './errors.js';
import type { Mailer } from './mailer.js';
import type { OrderStore } from './orders.js';

const money = (cents: number): string => `${String(Math.floor(cents / 100))}.${String(cents % 100).padStart(2, '0')}`;

/** Order receipts by email. A receipt is personal data, so it goes to the account's verified address only. */
export class Receipts {
  constructor(
    private readonly accounts: AccountStore,
    private readonly orders: OrderStore,
    private readonly mailer: Mailer,
  ) {}

  /** Sends an order's receipt (SECURITY.md, rule 1); the address it went to. */
  send(orderId: string): string {
    const order = this.orders.get(orderId);
    const account = this.accounts.get(order.userId);
    if (!account.emailVerified) {
      throw new ServiceError('unverified', `${account.id} has not verified ${account.email} yet`);
    }
    const lines = order.items.map((item) => `${String(item.qty)} × ${item.sku}  ${money(item.qty * item.unitPriceCents)}`);
    this.mailer.send({
      to: account.email,
      subject: `Your receipt for ${order.id}`,
      text: [
        `Hello ${account.name},`,
        '',
        ...lines,
        `Total  ${money(order.totalCents)}`,
        order.giftFor === null ? `Shipping to ${order.shipTo.line1}, ${order.shipTo.city}` : 'Shipping to your gift’s recipient',
      ].join('\n'),
      attachments: [],
    });
    return account.email;
  }
}
