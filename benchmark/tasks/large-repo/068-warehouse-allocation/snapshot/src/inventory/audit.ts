import { isPickable } from '../model/location.js';
import type { Inventory } from './inventory.js';

export type AuditKind = 'ledger_mismatch' | 'over_reserved' | 'reserved_unpickable' | 'reserved_held' | 'orphan_reservation';

export interface AuditIssue {
  readonly kind: AuditKind;
  readonly detail: string;
}

/** Checks the books against themselves: balances against the ledger, reservations against stock and orders. */
export function auditInventory(inventory: Inventory): AuditIssue[] {
  const issues: AuditIssue[] = [];
  const replayed = inventory.ledger.replay();
  const balances = new Map(inventory.stock.list().map((balance) => [`${balance.location}|${balance.sku}|${balance.lot}`, balance.quantity]));
  for (const key of new Set([...replayed.keys(), ...balances.keys()])) {
    if ((replayed.get(key) ?? 0) !== (balances.get(key) ?? 0)) {
      issues.push({ kind: 'ledger_mismatch', detail: `${key}: ledger ${replayed.get(key) ?? 0}, balance ${balances.get(key) ?? 0}` });
    }
  }
  const seen = new Set<string>();
  for (const reservation of inventory.reservations.all()) {
    const key = `${reservation.location}|${reservation.sku}|${reservation.lot}`;
    if (!seen.has(key)) {
      seen.add(key);
      const reserved = inventory.reservations.reserved(reservation.location, reservation.sku, reservation.lot);
      const onHand = inventory.onHand(reservation.location, reservation.sku, reservation.lot);
      if (reserved > onHand) {
        issues.push({ kind: 'over_reserved', detail: `${key}: ${reserved} reserved, ${onHand} on hand` });
      }
    }
    if (!isPickable(inventory.location(reservation.location))) {
      issues.push({ kind: 'reserved_unpickable', detail: `reservation ${reservation.id} at ${reservation.location}` });
    }
    if (inventory.lots.find(reservation.sku, reservation.lot)?.held === true) {
      issues.push({ kind: 'reserved_held', detail: `reservation ${reservation.id} in held lot ${reservation.lot}` });
    }
    const order = inventory.orders.find(reservation.order);
    if (order === undefined || order.status === 'cancelled' || order.status === 'shipped') {
      issues.push({ kind: 'orphan_reservation', detail: `reservation ${reservation.id} for ${reservation.order}` });
    }
  }
  return issues;
}
