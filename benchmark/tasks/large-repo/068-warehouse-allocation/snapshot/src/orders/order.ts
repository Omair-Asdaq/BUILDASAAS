import { StockError } from '../errors.js';
import { checkDate, compareDates } from '../util/dates.js';

export type OrderStatus = 'open' | 'allocated' | 'partially-allocated' | 'backordered' | 'picked' | 'shipped' | 'cancelled';

export interface OrderLine {
  readonly line: number;
  readonly sku: string;
  /** In eaches. */
  readonly quantity: number;
}

/** Stock picked for an order, waiting in staging. */
export interface PickedStock {
  readonly line: number;
  readonly sku: string;
  readonly lot: string;
  readonly location: string;
  quantity: number;
}

export interface Order {
  readonly id: string;
  readonly customer: string | null;
  /** The warehouse it ships from. */
  readonly warehouse: string;
  readonly lines: readonly OrderLine[];
  /** 1 is the most urgent, 9 the least. */
  readonly priority: number;
  readonly orderedAt: string;
  readonly shipDate: string;
  /** Ship everything at once or nothing. */
  readonly shipComplete: boolean;
  /** May be sourced from other warehouses. */
  readonly allowSplit: boolean;
  status: OrderStatus;
  readonly picked: PickedStock[];
  /** Eaches shipped so far, per line. */
  readonly shipped: { line: number; quantity: number }[];
}

export interface OrderInput {
  id: string;
  customer?: string | null;
  warehouse: string;
  lines: { line?: number; sku: string; quantity: number }[];
  priority?: number;
  orderedAt: string;
  shipDate?: string;
  shipComplete?: boolean;
  allowSplit?: boolean;
}

export function checkOrder(input: OrderInput): Order {
  if (!/^[A-Z0-9][A-Z0-9-]{1,23}$/.test(input.id)) {
    throw new StockError('invalid_input', `'${input.id}' is not an order id`);
  }
  if (input.lines.length === 0) {
    throw new StockError('invalid_input', `${input.id} has no lines`);
  }
  const lines = input.lines.map((line, index): OrderLine => {
    const number = line.line ?? index + 1;
    if (!Number.isInteger(number) || number <= 0) {
      throw new StockError('invalid_input', `${input.id}: line numbers are positive whole numbers`);
    }
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
      throw new StockError('invalid_quantity', `${input.id} line ${number}: the quantity must be a positive whole number`);
    }
    return { line: number, sku: line.sku, quantity: line.quantity };
  });
  if (new Set(lines.map((line) => line.line)).size !== lines.length) {
    throw new StockError('invalid_input', `${input.id} numbers two lines the same`);
  }
  const priority = input.priority ?? 5;
  if (!Number.isInteger(priority) || priority < 1 || priority > 9) {
    throw new StockError('invalid_input', `${input.id}: priority is 1 to 9`);
  }
  const orderedAt = checkDate(input.orderedAt);
  const shipDate = checkDate(input.shipDate ?? input.orderedAt);
  if (compareDates(shipDate, orderedAt) < 0) {
    throw new StockError('invalid_input', `${input.id} ships before it was ordered`);
  }
  return {
    id: input.id,
    customer: input.customer ?? null,
    warehouse: input.warehouse,
    lines,
    priority,
    orderedAt,
    shipDate,
    shipComplete: input.shipComplete ?? false,
    allowSplit: input.allowSplit ?? false,
    status: 'open',
    picked: [],
    shipped: [],
  };
}

/** Orders by id. */
export class OrderBook {
  private readonly orders = new Map<string, Order>();

  add(order: Order): Order {
    if (this.orders.has(order.id)) {
      throw new StockError('duplicate', `order ${order.id} exists`);
    }
    this.orders.set(order.id, order);
    return order;
  }

  find(id: string): Order | undefined {
    return this.orders.get(id);
  }

  get(id: string): Order {
    const order = this.orders.get(id);
    if (order === undefined) {
      throw new StockError('unknown_order', `no order ${id}`);
    }
    return order;
  }

  all(): Order[] {
    return [...this.orders.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /** Orders still to be allocated in full: open, partially allocated or backordered. */
  open(): Order[] {
    return this.all().filter((order) => order.status === 'open' || order.status === 'partially-allocated' || order.status === 'backordered');
  }
}
