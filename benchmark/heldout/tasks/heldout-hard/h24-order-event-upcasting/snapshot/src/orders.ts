import { assertCan, fold } from './aggregate.js';
import type { OrderState } from './aggregate.js';
import { decode, encode } from './codec.js';
import { StoreError } from './errors.js';
import { orderStream } from './events.js';
import type { OrderEvent, OrderPlacedV1 } from './events.js';
import { formatMajor, lineTotal, parseMajor } from './money.js';
import type { EventStore } from './store.js';

const ORDER_ID = /^[A-Z0-9][A-Z0-9-]{2,19}$/;
const TEXT_MAX = 80;

/** A line as a caller gives it: a unit price in major units, two decimals. */
export interface LineInput {
  sku: string;
  qty: number;
  unitPrice: string;
}

function requireText(value: string, field: string): string {
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > TEXT_MAX) {
    throw new StoreError('invalid_input', `${field} must be 1 to ${String(TEXT_MAX)} characters`);
  }
  return trimmed;
}

export class OrderService {
  constructor(private readonly store: EventStore) {}

  place(orderId: string, customer: string, lines: readonly LineInput[]): OrderState {
    if (!ORDER_ID.test(orderId)) {
      throw new StoreError('invalid_input', `not an order id: ${orderId}`);
    }
    const name = requireText(customer, 'a customer');
    if (lines.length === 0) {
      throw new StoreError('invalid_input', 'an order has at least one line');
    }
    const parsed = lines.map((line) => {
      if (!Number.isInteger(line.qty) || line.qty < 1) {
        throw new StoreError('invalid_input', `a quantity is a whole number of at least 1 (${line.sku})`);
      }
      return { sku: requireText(line.sku, 'a sku'), qty: line.qty, unitPriceMinor: parseMajor(line.unitPrice) };
    });
    if (this.store.stream(orderStream(orderId)).length > 0) {
      throw new StoreError('duplicate', `order ${orderId} was already placed`);
    }
    const totalMinor = parsed.reduce((total, line) => total + lineTotal(line.qty, line.unitPriceMinor), 0);
    const placed: OrderPlacedV1 = {
      type: 'OrderPlaced',
      version: 1,
      orderId,
      customer: name,
      lines: parsed.map((line) => ({ sku: line.sku, qty: line.qty, unitPrice: formatMajor(line.unitPriceMinor) })),
      total: formatMajor(totalMinor),
    };
    this.store.append(orderStream(orderId), 0, [encode(placed)]);
    return this.get(orderId);
  }

  ship(orderId: string, carrier: string): OrderState {
    const state = this.get(orderId);
    assertCan(state, 'ship');
    const event: OrderEvent = { type: 'OrderShipped', version: 1, orderId, carrier: requireText(carrier, 'a carrier') };
    this.store.append(orderStream(orderId), state.seq, [encode(event)]);
    return this.get(orderId);
  }

  cancel(orderId: string, reason: string): OrderState {
    const state = this.get(orderId);
    assertCan(state, 'cancel');
    const event: OrderEvent = { type: 'OrderCancelled', version: 1, orderId, reason: requireText(reason, 'a reason') };
    this.store.append(orderStream(orderId), state.seq, [encode(event)]);
    return this.get(orderId);
  }

  get(orderId: string): OrderState {
    const state = fold(this.readStream(orderId));
    if (state === null) {
      throw new StoreError('not_found', `no order ${orderId}`);
    }
    return state;
  }

  /** The order's events, in order, as every reader sees them. */
  readStream(orderId: string): OrderEvent[] {
    return this.store.stream(orderStream(orderId)).map(decode);
  }
}
