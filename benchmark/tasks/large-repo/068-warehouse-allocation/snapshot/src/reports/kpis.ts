import type { Inventory } from '../inventory/inventory.js';
import { daysBetween } from '../util/dates.js';

export interface Kpis {
  /** Mean days from an order being placed to its last shipment, for shipped orders. */
  readonly orderCycleDays: number | null;
  /** Mean days from a lot's receipt to its put-away, for lots put away. */
  readonly dockToStockDays: number | null;
  /** Shipped orders that shipped on or before their ship date, as a percentage. */
  readonly onTimePercent: number | null;
  /** Picks confirmed short, as a percentage of picks. */
  readonly shortPickPercent: number | null;
}

const mean = (values: readonly number[]) => (values.length === 0 ? null : Math.round((values.reduce((total, value) => total + value, 0) / values.length) * 10) / 10);

export function kpis(inventory: Inventory): Kpis {
  const shipped = inventory.orders.all().filter((order) => order.status === 'shipped');
  const lastShip = (orderId: string) =>
    inventory.ledger
      .forReference(orderId)
      .filter((movement) => movement.kind === 'ship')
      .map((movement) => movement.date)
      .sort()
      .pop();
  const cycle = shipped.map((order) => daysBetween(order.orderedAt, lastShip(order.id) ?? order.orderedAt));
  const onTime = shipped.filter((order) => (lastShip(order.id) ?? order.shipDate) <= order.shipDate).length;
  const putaways = inventory.ledger.all().filter((movement) => movement.reference === 'putaway');
  const dock = putaways.map((movement) => daysBetween(inventory.lots.get(movement.sku, movement.lot).receivedAt, movement.date));
  const picks = inventory.ledger.all().filter((movement) => movement.kind === 'pick').length;
  const shorts = inventory.ledger.all().filter((movement) => movement.reason === 'short pick').length;
  return {
    orderCycleDays: mean(cycle),
    dockToStockDays: mean(dock),
    onTimePercent: shipped.length === 0 ? null : Math.round((onTime / shipped.length) * 1000) / 10,
    shortPickPercent: picks + shorts === 0 ? null : Math.round((shorts / (picks + shorts)) * 1000) / 10,
  };
}
