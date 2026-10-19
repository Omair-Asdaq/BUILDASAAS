import { StoreError } from './errors.js';
import type { EventEnvelope, OrderEvent, OrderLineV1 } from './events.js';
import type { NewEvent } from './store.js';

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

function linesV1(envelope: EventEnvelope, value: unknown): OrderLineV1[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw invalid(envelope, 'lines must be a non-empty list');
  }
  return value.map((entry, index) => {
    const line = (entry ?? {}) as Record<string, unknown>;
    if (!isText(line.sku) || !isCount(line.qty) || !isText(line.unitPrice)) {
      throw invalid(envelope, `line ${String(index + 1)} needs a sku, a quantity and a unit price`);
    }
    return { sku: line.sku, qty: line.qty, unitPrice: line.unitPrice };
  });
}

/** The event an envelope holds, its shape checked for its type and version. */
export function decode(envelope: EventEnvelope): OrderEvent {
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

/** An event as it is appended: its type and version beside its data. */
export function encode(event: OrderEvent): NewEvent {
  const { type, version, ...data } = event;
  return { type, version, data: JSON.stringify(data) };
}
