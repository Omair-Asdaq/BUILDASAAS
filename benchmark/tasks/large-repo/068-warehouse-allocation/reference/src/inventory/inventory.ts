import { StockError } from '../errors.js';
import { orderStatus } from '../allocation/allocate.js';
import { Reservations } from '../allocation/reservations.js';
import type { Reservation } from '../allocation/reservations.js';
import { checkLocation, compareWalk, isPickable } from '../model/location.js';
import type { Location, LocationInput, LocationKind } from '../model/location.js';
import { checkCustomer, checkWarehouse } from '../model/parties.js';
import type { Customer, Warehouse } from '../model/parties.js';
import { checkSku, toEaches } from '../model/sku.js';
import type { PackUnit, Sku, SkuInput } from '../model/sku.js';
import { checkOrder, OrderBook } from '../orders/order.js';
import type { Order, OrderInput } from '../orders/order.js';
import { addDays, checkDate, compareDates } from '../util/dates.js';
import { Ledger } from './ledger.js';
import type { Movement } from './ledger.js';
import { Lots } from './lots.js';
import { Stock } from './stock.js';

export interface ReceiveInput {
  location: string;
  sku: string;
  quantity: number;
  unit?: PackUnit;
  /** The supplier's lot; lot-tracked SKUs need one, others get an internal lot. */
  lot?: string;
  expiry?: string;
  date: string;
  reference?: string;
  unitCost?: number;
}

export interface MoveInput {
  sku: string;
  lot: string;
  from: string;
  to: string;
  quantity: number;
  date: string;
  reference?: string;
}

export interface AdjustInput {
  sku: string;
  lot: string;
  location: string;
  /** Eaches found (positive) or lost (negative). */
  delta: number;
  date: string;
  reason: string;
}

export interface AdjustResult {
  readonly movement: Movement;
  /** Reservations given up because the stock under them went. */
  readonly released: readonly Reservation[];
}

/** The warehouse model and its state: master data, lots, the ledger, balances, orders and reservations. */
export class Inventory {
  readonly skus = new Map<string, Sku>();
  readonly warehouses = new Map<string, Warehouse>();
  readonly locations = new Map<string, Location>();
  readonly customers = new Map<string, Customer>();
  readonly lots = new Lots();
  readonly ledger = new Ledger();
  readonly stock = new Stock();
  readonly reservations = new Reservations();
  readonly orders = new OrderBook();
  /** Min/max levels for pick faces: the SKU kept there and the eaches to keep. */
  readonly replenishment = new Map<string, { sku: string; min: number; max: number }>();

  addSku(input: SkuInput): Sku {
    const sku = checkSku(input);
    if (this.skus.has(sku.code)) {
      throw new StockError('duplicate', `SKU ${sku.code} exists`);
    }
    this.skus.set(sku.code, sku);
    return sku;
  }

  addWarehouse(input: Parameters<typeof checkWarehouse>[0]): Warehouse {
    const warehouse = checkWarehouse(input);
    if (this.warehouses.has(warehouse.code)) {
      throw new StockError('duplicate', `warehouse ${warehouse.code} exists`);
    }
    this.warehouses.set(warehouse.code, warehouse);
    return warehouse;
  }

  addLocation(input: LocationInput): Location {
    this.warehouse(input.warehouse);
    const location = checkLocation(input);
    if (this.locations.has(location.code)) {
      throw new StockError('duplicate', `location ${location.code} exists`);
    }
    this.locations.set(location.code, location);
    return location;
  }

  addCustomer(input: Parameters<typeof checkCustomer>[0]): Customer {
    const customer = checkCustomer(input);
    if (this.customers.has(customer.code)) {
      throw new StockError('duplicate', `customer ${customer.code} exists`);
    }
    this.customers.set(customer.code, customer);
    return customer;
  }

  addOrder(input: OrderInput): Order {
    const order = checkOrder(input);
    this.warehouse(order.warehouse);
    if (order.customer !== null) {
      this.customer(order.customer);
    }
    for (const line of order.lines) {
      this.sku(line.sku);
    }
    return this.orders.add(order);
  }

  sku(code: string): Sku {
    return this.skus.get(code) ?? fail('unknown_sku', `no SKU ${code}`);
  }

  warehouse(code: string): Warehouse {
    return this.warehouses.get(code) ?? fail('unknown_warehouse', `no warehouse ${code}`);
  }

  location(code: string): Location {
    return this.locations.get(code) ?? fail('unknown_location', `no location ${code}`);
  }

  customer(code: string): Customer {
    return this.customers.get(code) ?? fail('unknown_customer', `no customer ${code}`);
  }

  /** A warehouse's locations (of some kinds), in walk sequence. */
  locationsIn(warehouse: string, kinds?: readonly LocationKind[]): Location[] {
    return [...this.locations.values()].filter((location) => location.warehouse === warehouse && (kinds === undefined || kinds.includes(location.kind))).sort(compareWalk);
  }

  receive(input: ReceiveInput): Movement {
    const sku = this.sku(input.sku);
    const location = this.location(input.location);
    const date = checkDate(input.date);
    if (location.blocked) {
      throw new StockError('location_blocked', `${location.code} is blocked`);
    }
    if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
      throw new StockError('invalid_quantity', `receive a positive whole number, not ${input.quantity}`);
    }
    const eaches = toEaches(sku, input.quantity, input.unit ?? 'each');
    if (sku.lotTracked && input.lot === undefined) {
      throw new StockError('invalid_input', `${sku.code} is lot-tracked; a receipt needs its lot`);
    }
    const code = input.lot ?? this.lots.nextInternal();
    const expiry = input.expiry !== undefined ? checkDate(input.expiry) : sku.lotTracked && sku.shelfLifeDays !== null ? addDays(date, sku.shelfLifeDays) : null;
    this.checkCapacity(location, eaches);
    this.lots.register({ sku: sku.code, code, expiry, receivedAt: date, unitCost: input.unitCost ?? sku.unitCost });
    const movement = this.ledger.record({ kind: 'receipt', sku: sku.code, lot: code, from: null, to: location.code, quantity: eaches, date, reference: input.reference ?? 'receipt', reason: null });
    this.stock.apply(movement);
    return movement;
  }

  move(input: MoveInput): Movement {
    const from = this.location(input.from);
    const to = this.location(input.to);
    this.sku(input.sku);
    if (to.blocked) {
      throw new StockError('location_blocked', `${to.code} is blocked`);
    }
    const free = this.stock.get(from.code, input.sku, input.lot) - this.reservations.reserved(from.code, input.sku, input.lot);
    if (input.quantity > free) {
      throw new StockError('insufficient_stock', `${from.code} has ${Math.max(0, free)} of ${input.sku} lot ${input.lot} free to move`);
    }
    this.checkCapacity(to, input.quantity);
    const movement = this.ledger.record({ kind: 'move', sku: input.sku, lot: input.lot, from: from.code, to: to.code, quantity: input.quantity, date: checkDate(input.date), reference: input.reference ?? 'move', reason: null });
    this.stock.apply(movement);
    return movement;
  }

  /** Records stock found or lost at a location. */
  adjust(input: AdjustInput): AdjustResult {
    const location = this.location(input.location);
    this.sku(input.sku);
    if (!Number.isInteger(input.delta) || input.delta === 0) {
      throw new StockError('invalid_quantity', 'an adjustment changes stock by a whole number of eaches');
    }
    const onHand = this.stock.get(location.code, input.sku, input.lot);
    if (onHand + input.delta < 0) {
      throw new StockError('insufficient_stock', `${location.code} holds ${onHand} of ${input.sku} lot ${input.lot}`);
    }
    const lost = input.delta < 0;
    const movement = this.ledger.record({
      kind: 'adjustment',
      sku: input.sku,
      lot: input.lot,
      from: lost ? location.code : null,
      to: lost ? null : location.code,
      quantity: Math.abs(input.delta),
      date: checkDate(input.date),
      reference: 'adjustment',
      reason: input.reason,
    });
    this.stock.apply(movement);
    return { movement, released: lost ? this.releaseShortage(location.code, input.sku, input.lot) : [] };
  }

  /**
   * Gives up reservations on a balance that now holds less than is reserved on it: lowest priority first
   * (then latest ordered, then highest order id), each only as far as needed. Returns them as they were.
   */
  private releaseShortage(location: string, sku: string, lot: string): Reservation[] {
    let over = this.reservations.reserved(location, sku, lot) - this.stock.get(location, sku, lot);
    if (over <= 0) {
      return [];
    }
    const victims = this.reservations.onBalance(location, sku, lot).sort((a, b) => {
      const x = this.orders.get(a.order);
      const y = this.orders.get(b.order);
      return y.priority - x.priority || compareDates(y.orderedAt, x.orderedAt) || (y.id < x.id ? -1 : y.id > x.id ? 1 : 0) || b.id - a.id;
    });
    const released: Reservation[] = [];
    for (const victim of victims) {
      if (over <= 0) {
        break;
      }
      released.push(victim);
      const cut = Math.min(over, victim.quantity);
      this.reservations.reduce(victim.id, cut);
      over -= cut;
    }
    for (const id of new Set(released.map((reservation) => reservation.order))) {
      const order = this.orders.get(id);
      order.status = orderStatus(this, order);
    }
    return released;
  }

  onHand(location: string, sku: string, lot: string): number {
    return this.stock.get(location, sku, lot);
  }

  /** What could still be reserved on a balance: nothing at unpickable locations or in held lots. */
  available(location: string, sku: string, lot: string): number {
    const place = this.location(location);
    if (!isPickable(place) || this.lots.find(sku, lot)?.held === true) {
      return 0;
    }
    return Math.max(0, this.stock.get(location, sku, lot) - this.reservations.reserved(location, sku, lot));
  }

  private checkCapacity(location: Location, adding: number): void {
    if (location.capacity > 0 && this.stock.atLocation(location.code) + adding > location.capacity) {
      throw new StockError('capacity_exceeded', `${location.code} holds at most ${location.capacity} eaches`);
    }
  }
}

function fail(code: 'unknown_sku' | 'unknown_warehouse' | 'unknown_location' | 'unknown_customer', message: string): never {
  throw new StockError(code, message);
}
