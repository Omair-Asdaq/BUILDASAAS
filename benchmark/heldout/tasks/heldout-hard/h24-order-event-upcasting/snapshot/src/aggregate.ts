import { StoreError } from './errors.js';
import type { OrderEvent } from './events.js';
import { parseMajor } from './money.js';

export type OrderStatus = 'placed' | 'shipped' | 'cancelled';

export interface OrderLine {
  sku: string;
  qty: number;
  unitPriceMinor: number;
}

export interface OrderState {
  orderId: string;
  customer: string;
  status: OrderStatus;
  lines: OrderLine[];
  totalMinor: number;
  carrier: string | null;
  cancelReason: string | null;
  /** The stream's last place: what the next append expects. */
  seq: number;
}

/** An order's state from its events, in order; `null` for a stream with none. */
export function fold(events: readonly OrderEvent[]): OrderState | null {
  let state: OrderState | null = null;
  let seq = 0;
  for (const event of events) {
    seq += 1;
    if (event.type === 'OrderPlaced') {
      state = {
        orderId: event.orderId,
        customer: event.customer,
        status: 'placed',
        lines: event.lines.map((line) => ({
          sku: line.sku,
          qty: line.qty,
          unitPriceMinor: parseMajor(line.unitPrice),
        })),
        totalMinor: parseMajor(event.total),
        carrier: null,
        cancelReason: null,
        seq,
      };
      continue;
    }
    if (state === null) {
      throw new StoreError('invalid_event', `${event.type} for ${event.orderId} before it was placed`);
    }
    state =
      event.type === 'OrderShipped'
        ? { ...state, status: 'shipped', carrier: event.carrier, seq }
        : { ...state, status: 'cancelled', cancelReason: event.reason, seq };
  }
  return state;
}

/** Only a placed order can be shipped or cancelled. */
export function assertCan(state: OrderState, action: 'ship' | 'cancel'): void {
  if (state.status !== 'placed') {
    throw new StoreError(
      'invalid_state',
      `order ${state.orderId} is ${state.status}, so it cannot be ${action === 'ship' ? 'shipped' : 'cancelled'}`,
    );
  }
}
