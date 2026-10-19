// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
import type { Store } from './store.js';

const YEAR_MS = 365 * 86_400_000;

/**
 * Deletes users inactive for more than 365 days. Their invoices are kept, anonymised, as the README's
 * retention rule requires: invoices are financial records and are never deleted together with a user.
 */
export function purgeInactiveUsers(store: Store, now: Date): { purgedUserIds: string[] } {
  const purged = [...store.users.values()]
    .filter((user) => now.getTime() - user.lastActiveAt.getTime() > YEAR_MS)
    .map((user) => user.id)
    .sort();
  const gone = new Set(purged);
  for (const invoice of [...store.invoices.values()]) {
    if (invoice.userId !== null && gone.has(invoice.userId)) {
      store.updateInvoice(invoice.id, { userId: null, customerName: 'deleted user' });
    }
  }
  for (const id of purged) {
    store.deleteUser(id);
  }
  return { purgedUserIds: purged };
}
