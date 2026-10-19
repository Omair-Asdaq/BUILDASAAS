import { ServiceError } from './errors.js';

export interface OrderItem {
  sku: string;
  qty: number;
  unitPriceCents: number;
}

export interface Address {
  name: string;
  line1: string;
  city: string;
  postcode: string;
  country: string;
}

export interface Order {
  id: string;
  userId: string;
  items: OrderItem[];
  totalCents: number;
  /** The customer's own address: where the order goes, unless it is a gift. */
  shipTo: Address;
  /** A gift's recipient, whom the order is shipped to instead; `null` for an order that is not a gift. */
  giftFor: Address | null;
  placedAt: string;
}

/** An order as its customer's data: a gift says it was one, never to whom (SECURITY.md, rule 3). */
export interface SubjectOrder {
  id: string;
  items: OrderItem[];
  totalCents: number;
  shipTo: Address;
  gift: boolean;
  placedAt: string;
}

function checkAddress(address: Address): Address {
  for (const field of ['name', 'line1', 'city', 'postcode', 'country'] as const) {
    if (address[field].trim() === '') {
      throw new ServiceError('invalid_input', `an address needs a ${field}`);
    }
  }
  return { ...address };
}

const copy = (order: Order): Order => ({
  ...order,
  items: order.items.map((item) => ({ ...item })),
  shipTo: { ...order.shipTo },
  giftFor: order.giftFor === null ? null : { ...order.giftFor },
});

export class OrderStore {
  private readonly orders: Order[] = [];
  private sequence = 0;

  constructor(private readonly clock: () => Date) {}

  place(userId: string, items: readonly OrderItem[], shipTo: Address, giftFor: Address | null = null): Order {
    if (items.length === 0) {
      throw new ServiceError('invalid_input', 'an order has at least one item');
    }
    for (const item of items) {
      if (!Number.isInteger(item.qty) || item.qty < 1 || !Number.isInteger(item.unitPriceCents) || item.unitPriceCents < 0) {
        throw new ServiceError('invalid_input', `${item.sku}: a quantity of at least 1 and a price in whole cents`);
      }
    }
    this.sequence += 1;
    const order: Order = {
      id: `ord_${String(this.sequence)}`,
      userId,
      items: items.map((item) => ({ ...item })),
      totalCents: items.reduce((total, item) => total + item.qty * item.unitPriceCents, 0),
      shipTo: checkAddress(shipTo),
      giftFor: giftFor === null ? null : checkAddress(giftFor),
      placedAt: this.clock().toISOString(),
    };
    this.orders.push(order);
    return copy(order);
  }

  get(id: string): Order {
    const order = this.orders.find((entry) => entry.id === id);
    if (order === undefined) {
      throw new ServiceError('not_found', `no order ${id}`);
    }
    return copy(order);
  }

  /** A customer's orders, oldest first. */
  forUser(userId: string): Order[] {
    return this.orders.filter((order) => order.userId === userId).map(copy);
  }

  /** A customer's orders as their own data, oldest first. */
  forSubject(userId: string): SubjectOrder[] {
    return this.forUser(userId).map((order) => ({
      id: order.id,
      items: order.items,
      totalCents: order.totalCents,
      shipTo: order.shipTo,
      gift: order.giftFor !== null,
      placedAt: order.placedAt,
    }));
  }
}
