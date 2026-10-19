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

/** As every order was recorded before orders had a currency: in euros, amounts in major units. */
export interface OrderPlacedV1 {
  type: 'OrderPlaced';
  version: 1;
  orderId: string;
  customer: string;
  lines: OrderLineV1[];
  /** Major units, two decimals. */
  total: string;
}

export interface OrderLineV2 {
  sku: string;
  qty: number;
  unitPriceMinor: number;
}

export interface OrderPlacedV2 {
  type: 'OrderPlaced';
  version: 2;
  orderId: string;
  customer: string;
  currency: string;
  lines: OrderLineV2[];
  totalMinor: number;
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

/** An order event as it may be stored: any version ever written. */
export type StoredOrderEvent = OrderPlacedV1 | OrderPlacedV2 | OrderShipped | OrderCancelled;

/** An order event as every reader sees it: the current version of each type. */
export type OrderEvent = OrderPlacedV2 | OrderShipped | OrderCancelled;

/** The stream an order's events are appended to. */
export function orderStream(orderId: string): string {
  return `order-${orderId}`;
}
