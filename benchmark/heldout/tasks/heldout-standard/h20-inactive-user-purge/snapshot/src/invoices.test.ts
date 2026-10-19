import { describe, expect, it } from 'vitest';

import { invoicesOf, issueInvoice } from './invoices.js';
import { Store } from './store.js';

describe('invoices', () => {
  it('are issued in the user’s name and listed by user', () => {
    const store = new Store();
    store.addUser({ id: 'u1', name: 'Ada', email: 'ada@example.org', lastActiveAt: new Date('2026-10-01') });
    issueInvoice(store, 'i1', 'u1', 1_500, new Date('2026-09-01'));
    expect(invoicesOf(store, 'u1')).toEqual([
      { id: 'i1', userId: 'u1', customerName: 'Ada', amountCents: 1_500, issuedAt: new Date('2026-09-01') },
    ]);
  });

  it('refuse an unknown user', () => {
    expect(() => issueInvoice(new Store(), 'i1', 'nobody', 1, new Date())).toThrow(/no user/);
  });
});
