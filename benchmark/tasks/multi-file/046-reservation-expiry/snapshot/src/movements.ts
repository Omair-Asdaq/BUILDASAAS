import type { InventoryEvent } from './events.js';
import type { ReservationLine } from './reservations.js';

export type MovementKind = 'in' | 'out' | 'correction';

export interface Movement {
  readonly at: number;
  readonly kind: MovementKind;
  /** Signed: units in are positive, units out negative. */
  readonly quantity: number;
  /** Units on hand after this movement. */
  readonly balance: number;
  readonly note: string;
}

/** How one event moves one SKU physically, or `null` when it does not. */
function movementOf(
  sku: string,
  event: InventoryEvent,
  orderLines: (orderId: string) => readonly ReservationLine[],
): { kind: MovementKind; quantity: number; note: string } | null {
  if (event.type === 'received' && event.sku === sku) {
    return { kind: 'in', quantity: event.quantity, note: 'received' };
  }
  if (event.type === 'adjusted' && event.sku === sku) {
    return { kind: 'correction', quantity: event.delta, note: event.reason };
  }
  if (event.type === 'ordered') {
    const line = orderLines(event.orderId).find((candidate) => candidate.sku === sku);
    return line === undefined ? null : { kind: 'out', quantity: -line.quantity, note: `order ${event.orderId}` };
  }
  return null;
}

/**
 * The physical movements of one SKU, oldest first, with the balance on hand after each: goods received,
 * corrections, and units shipped by orders. A reservation moves nothing physically, so none appears here.
 */
export function movementsOf(
  sku: string,
  events: readonly InventoryEvent[],
  orderLines: (orderId: string) => readonly ReservationLine[],
): Movement[] {
  let balance = 0;
  const movements: Movement[] = [];
  for (const event of events) {
    const movement = movementOf(sku, event, orderLines);
    if (movement !== null) {
      balance += movement.quantity;
      movements.push({ at: event.at, ...movement, balance });
    }
  }
  return movements;
}
