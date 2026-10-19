import type { Invoice, User } from './types.js';

/** Users and invoices by id. */
export class Store {
  readonly users = new Map<string, User>();
  readonly invoices = new Map<string, Invoice>();

  addUser(user: User): void {
    this.users.set(user.id, user);
  }

  deleteUser(id: string): boolean {
    return this.users.delete(id);
  }

  addInvoice(invoice: Invoice): void {
    this.invoices.set(invoice.id, invoice);
  }

  deleteInvoice(id: string): boolean {
    return this.invoices.delete(id);
  }

  updateInvoice(id: string, patch: Partial<Omit<Invoice, 'id'>>): Invoice | null {
    const invoice = this.invoices.get(id);
    if (invoice === undefined) {
      return null;
    }
    const next = { ...invoice, ...patch };
    this.invoices.set(id, next);
    return next;
  }
}
