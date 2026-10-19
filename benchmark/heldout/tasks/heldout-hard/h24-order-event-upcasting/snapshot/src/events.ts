/** One stored event: its stream, its place in the stream and in the store, its type, version and data. */
export interface EventEnvelope {
  readonly stream: string;
  /** Its place in its stream: 1, 2, 3, … */
  readonly seq: number;
  /** Its place in the whole store: 1, 2, 3, … */
  readonly position: number;
  readonly type: string;
  /** The version of the data's shape for this type. */
  readonly version: number;
  /** When it was appended, ISO 8601 UTC. */
  readonly at: string;
  /** The data as JSON text, exactly as it was appended. */
  readonly data: string;
}

export interface OrderLineV1 {
  sku: string;
  qty: number;
  /** Major units, two decimals: `"4.25"`. */
  unitPrice: string;
}

export interface OrderPlacedV1 {
  type: 'OrderPlaced';
  version: 1;
  orderId: string;
  customer: string;
  lines: OrderLineV1[];
  /** Major units, two decimals. */
  total: string;
}

export interface OrderShipped {
  type: 'OrderShipped';
  version: 1;
  orderId: string;
  carrier: string;
}

export interface OrderCancelled {
  type: 'OrderCancelled';
  version: 1;
  orderId: string;
  reason: string;
}

/** An order event as every reader sees it. */
export type OrderEvent = OrderPlacedV1 | OrderShipped | OrderCancelled;

/** The stream an order's events are appended to. */
export function orderStream(orderId: string): string {
  return `order-${orderId}`;
}
