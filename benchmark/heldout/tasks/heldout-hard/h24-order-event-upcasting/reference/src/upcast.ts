import type { OrderEvent, OrderPlacedV1, OrderPlacedV2, StoredOrderEvent } from './events.js';
import { parseMajor } from './money.js';

/** Before orders had a currency, every order was placed in euros (README, "History"). */
export const V1_CURRENCY = 'EUR';

/** A version 1 `OrderPlaced` as the version 2 event it stands for: in euros, its amounts in minor units. */
export function upcastPlacedV1(event: OrderPlacedV1): OrderPlacedV2 {
  return {
    type: 'OrderPlaced',
    version: 2,
    orderId: event.orderId,
    customer: event.customer,
    currency: V1_CURRENCY,
    lines: event.lines.map((line) => ({ sku: line.sku, qty: line.qty, unitPriceMinor: parseMajor(line.unitPrice) })),
    totalMinor: parseMajor(event.total),
  };
}

/**
 * A stored event at its current version. Stored events are never rewritten (README, rule 1): an old version is
 * upcast here, as it is read, and the store keeps it exactly as it was written.
 */
export function upcast(event: StoredOrderEvent): OrderEvent {
  return event.type === 'OrderPlaced' && event.version === 1 ? upcastPlacedV1(event) : event;
}
