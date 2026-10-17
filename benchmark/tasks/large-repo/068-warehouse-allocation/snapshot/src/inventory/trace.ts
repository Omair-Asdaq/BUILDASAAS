import type { Inventory } from './inventory.js';

export interface LotTrace {
  readonly sku: string;
  readonly lot: string;
  readonly received: number;
  /** Where it is now. */
  readonly onHand: readonly { readonly location: string; readonly quantity: number }[];
  /** Orders it shipped on, with quantities. */
  readonly shippedTo: readonly { readonly order: string; readonly quantity: number }[];
  readonly adjusted: number;
}

/** Where a lot went, for a recall: received, still on hand, shipped (per order), adjusted away. */
export function traceLot(inventory: Inventory, sku: string, lot: string): LotTrace {
  inventory.lots.get(sku, lot);
  const movements = inventory.ledger.forSku(sku).filter((movement) => movement.lot === lot);
  const shipped = new Map<string, number>();
  for (const movement of movements.filter((candidate) => candidate.kind === 'ship')) {
    shipped.set(movement.reference, (shipped.get(movement.reference) ?? 0) + movement.quantity);
  }
  return {
    sku,
    lot,
    received: movements.filter((movement) => movement.kind === 'receipt').reduce((total, movement) => total + movement.quantity, 0),
    onHand: inventory.stock.list({ sku, lot }).map((balance) => ({ location: balance.location, quantity: balance.quantity })),
    shippedTo: [...shipped].sort(([a], [b]) => (a < b ? -1 : 1)).map(([order, quantity]) => ({ order, quantity })),
    adjusted: movements.filter((movement) => movement.kind === 'adjustment').reduce((total, movement) => total + (movement.to === null ? -movement.quantity : movement.quantity), 0),
  };
}
