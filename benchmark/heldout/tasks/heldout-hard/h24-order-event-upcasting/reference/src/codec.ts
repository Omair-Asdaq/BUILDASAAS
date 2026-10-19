import { StoreError } from './errors.js';
import type { EventEnvelope, OrderEvent, OrderLineV1, OrderLineV2, StoredOrderEvent } from './events.js';
import { isCurrency } from './money.js';
import type { NewEvent } from './store.js';
import { upcast } from './upcast.js';

function invalid(envelope: EventEnvelope, reason: string): StoreError {
  return new StoreError(
    'invalid_event',
    `${envelope.stream}#${String(envelope.seq)} (${envelope.type} v${String(envelope.version)}): ${reason}`,
  );
}

function dataOf(envelope: EventEnvelope): Record<string, unknown> {
  let data: unknown;
  try {
    data = JSON.parse(envelope.data);
  } catch {
    throw invalid(envelope, 'its data is not JSON');
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw invalid(envelope, 'its data is not an object');
  }
  return data as Record<string, unknown>;
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1;
const isMinor = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

function linesOf(envelope: EventEnvelope, value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw invalid(envelope, 'lines must be a non-empty list');
  }
  return value.map((entry) => (entry ?? {}) as Record<string, unknown>);
}

function linesV1(envelope: EventEnvelope, value: unknown): OrderLineV1[] {
  return linesOf(envelope, value).map((line, index) => {
    if (!isText(line.sku) || !isCount(line.qty) || !isText(line.unitPrice)) {
      throw invalid(envelope, `line ${String(index + 1)} needs a sku, a quantity and a unit price`);
    }
    return { sku: line.sku, qty: line.qty, unitPrice: line.unitPrice };
  });
}

function linesV2(envelope: EventEnvelope, value: unknown): OrderLineV2[] {
  return linesOf(envelope, value).map((line, index) => {
    if (!isText(line.sku) || !isCount(line.qty) || !isMinor(line.unitPriceMinor)) {
      throw invalid(envelope, `line ${String(index + 1)} needs a sku, a quantity and a unit price in minor units`);
    }
    return { sku: line.sku, qty: line.qty, unitPriceMinor: line.unitPriceMinor };
  });
}

/** The event an envelope holds, at the version it was written in, its shape checked. */
export function decodeStored(envelope: EventEnvelope): StoredOrderEvent {
  const data = dataOf(envelope);
  switch (`${envelope.type}@${String(envelope.version)}`) {
    case 'OrderPlaced@1':
      if (!isText(data.orderId) || !isText(data.customer) || !isText(data.total)) {
        throw invalid(envelope, 'orderId, customer and total are required');
      }
      return {
        type: 'OrderPlaced',
        version: 1,
        orderId: data.orderId,
        customer: data.customer,
        lines: linesV1(envelope, data.lines),
        total: data.total,
      };
    case 'OrderPlaced@2':
      if (
        !isText(data.orderId) ||
        !isText(data.customer) ||
        !isText(data.currency) ||
        !isCurrency(data.currency) ||
        !isMinor(data.totalMinor)
      ) {
        throw invalid(envelope, 'orderId, customer, a known currency and totalMinor are required');
      }
      return {
        type: 'OrderPlaced',
        version: 2,
        orderId: data.orderId,
        customer: data.customer,
        currency: data.currency,
        lines: linesV2(envelope, data.lines),
        totalMinor: data.totalMinor,
      };
    case 'OrderShipped@1':
      if (!isText(data.orderId) || !isText(data.carrier)) {
        throw invalid(envelope, 'orderId and carrier are required');
      }
      return { type: 'OrderShipped', version: 1, orderId: data.orderId, carrier: data.carrier };
    case 'OrderCancelled@1':
      if (!isText(data.orderId) || !isText(data.reason)) {
        throw invalid(envelope, 'orderId and reason are required');
      }
      return { type: 'OrderCancelled', version: 1, orderId: data.orderId, reason: data.reason };
    default:
      throw invalid(envelope, 'no event of this type and version exists');
  }
}

/** The event an envelope holds, as every reader sees it: at the current version of its type. */
export function decode(envelope: EventEnvelope): OrderEvent {
  return upcast(decodeStored(envelope));
}

/** An event as it is appended: its type and version beside its data. Only current versions are written. */
export function encode(event: OrderEvent): NewEvent {
  const { type, version, ...data } = event;
  return { type, version, data: JSON.stringify(data) };
}
