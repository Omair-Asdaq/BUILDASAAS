import type { Inventory } from '../inventory/inventory.js';
import { table } from '../util/table.js';

export interface PickTask {
  readonly reservation: number;
  readonly order: string;
  readonly line: number;
  readonly warehouse: string;
  readonly location: string;
  readonly zone: string;
  readonly sequence: number;
  readonly sku: string;
  readonly lot: string;
  readonly quantity: number;
  /** Whole cases to take, at a case-pick location. */
  readonly cases: number;
  /** Eaches to take besides the cases. */
  readonly eaches: number;
}

/** The pick tasks for orders' reservations (all orders when none are given), in walk order per warehouse. */
export function pickList(inventory: Inventory, orders?: readonly string[]): PickTask[] {
  const wanted = orders === undefined ? null : new Set(orders);
  return inventory.reservations
    .all()
    .filter((reservation) => wanted === null || wanted.has(reservation.order))
    .map((reservation): PickTask => {
      const location = inventory.location(reservation.location);
      const caseSize = inventory.sku(reservation.sku).packs.case;
      const cases = location.pickUnit === 'case' && caseSize !== undefined ? Math.floor(reservation.quantity / caseSize) : 0;
      return {
        reservation: reservation.id,
        order: reservation.order,
        line: reservation.line,
        warehouse: reservation.warehouse,
        location: location.code,
        zone: location.zone,
        sequence: location.sequence,
        sku: reservation.sku,
        lot: reservation.lot,
        quantity: reservation.quantity,
        cases,
        eaches: reservation.quantity - cases * (caseSize ?? 0),
      };
    })
    .sort(
      (a, b) =>
        (a.warehouse < b.warehouse ? -1 : a.warehouse > b.warehouse ? 1 : 0) ||
        (a.zone < b.zone ? -1 : a.zone > b.zone ? 1 : 0) ||
        a.sequence - b.sequence ||
        (a.location < b.location ? -1 : a.location > b.location ? 1 : 0) ||
        (a.order < b.order ? -1 : a.order > b.order ? 1 : 0) ||
        a.line - b.line,
    );
}

export function formatPickList(tasks: readonly PickTask[]): string {
  return table(
    ['location', 'sku', 'lot', 'cases', 'eaches', 'order', 'line'],
    tasks.map((task) => [task.location, task.sku, task.lot, task.cases, task.eaches, task.order, task.line]),
  );
}
