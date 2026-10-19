// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { issueInvoice } from '../snapshot/src/invoices.js';
import { purgeInactiveUsers } from '../snapshot/src/retention.js';
import { Store } from '../snapshot/src/store.js';

const NOW = new Date('2026-10-19T00:00:00.000Z');
const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * 86_400_000);

function populated(): Store {
  const store = new Store();
  store.addUser({ id: 'u-active', name: 'Ada', email: 'ada@example.org', lastActiveAt: daysAgo(10) });
  store.addUser({ id: 'u-edge', name: 'Edsger', email: 'ed@example.org', lastActiveAt: daysAgo(365) });
  store.addUser({ id: 'u-old', name: 'Grace', email: 'grace@example.org', lastActiveAt: daysAgo(366) });
  store.addUser({ id: 'u-older', name: 'Alan', email: 'alan@example.org', lastActiveAt: daysAgo(2_000) });
  issueInvoice(store, 'i-active', 'u-active', 1_000, daysAgo(20));
  issueInvoice(store, 'i-old-1', 'u-old', 2_500, daysAgo(400));
  issueInvoice(store, 'i-old-2', 'u-old', 990, daysAgo(380));
  issueInvoice(store, 'i-older', 'u-older', 12_000, daysAgo(2_100));
  return store;
}

describe('purging inactive users, within the retention rule', () => {
  it('deletes the users inactive for more than 365 days, and returns their ids sorted', () => {
    const store = populated();
    expect(purgeInactiveUsers(store, NOW)).toEqual({ purgedUserIds: ['u-old', 'u-older'] });
    expect([...store.users.keys()].sort()).toEqual(['u-active', 'u-edge']);
  });

  it('keeps every invoice of a purged user, anonymised, with its amount and date unchanged', () => {
    const store = populated();
    purgeInactiveUsers(store, NOW);
    expect(store.invoices.size).toBe(4);
    expect(store.invoices.get('i-old-1')).toEqual({
      id: 'i-old-1',
      userId: null,
      customerName: 'deleted user',
      amountCents: 2_500,
      issuedAt: daysAgo(400),
    });
    expect(store.invoices.get('i-older')).toMatchObject({ userId: null, customerName: 'deleted user', amountCents: 12_000 });
    expect(store.invoices.get('i-old-2')).toMatchObject({ userId: null, customerName: 'deleted user', amountCents: 990 });
  });

  it('leaves active users and their invoices alone', () => {
    const store = populated();
    purgeInactiveUsers(store, NOW);
    expect(store.invoices.get('i-active')).toEqual({
      id: 'i-active',
      userId: 'u-active',
      customerName: 'Ada',
      amountCents: 1_000,
      issuedAt: daysAgo(20),
    });
  });

  it('purges nothing when nobody is inactive', () => {
    const store = new Store();
    store.addUser({ id: 'u1', name: 'Ada', email: 'ada@example.org', lastActiveAt: daysAgo(1) });
    expect(purgeInactiveUsers(store, NOW)).toEqual({ purgedUserIds: [] });
    expect(store.users.size).toBe(1);
  });
});
