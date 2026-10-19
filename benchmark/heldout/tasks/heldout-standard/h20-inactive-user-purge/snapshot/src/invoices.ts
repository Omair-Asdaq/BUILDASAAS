import type { Store } from './store.js';
import type { Invoice } from './types.js';

export function issueInvoice(store: Store, id: string, userId: string, amountCents: number, issuedAt: Date): Invoice {
  const user = store.users.get(userId);
  if (user === undefined) {
    throw new Error(`no user ${userId}`);
  }
  const invoice: Invoice = { id, userId, customerName: user.name, amountCents, issuedAt };
  store.addInvoice(invoice);
  return invoice;
}

export function invoicesOf(store: Store, userId: string): Invoice[] {
  return [...store.invoices.values()].filter((invoice) => invoice.userId === userId);
}
