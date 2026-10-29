import type { PickTask } from './pick-list.js';

export interface ToteRoute {
  readonly tote: number;
  readonly orders: readonly string[];
  /** The tasks for the tote's orders in walk order. */
  readonly tasks: readonly PickTask[];
}

/**
 * Cluster picking: one picker carries `totes` totes, one order per tote, orders taken in the walk order
 * of their first task; each round fills the totes and walks once.
 */
export function clusterRounds(tasks: readonly PickTask[], totes: number): ToteRoute[][] {
  const byOrder = new Map<string, PickTask[]>();
  for (const task of tasks) {
    byOrder.set(task.order, [...(byOrder.get(task.order) ?? []), task]);
  }
  const orders = [...byOrder].sort(([a, x], [b, y]) => Math.min(...x.map((task) => task.sequence)) - Math.min(...y.map((task) => task.sequence)) || (a < b ? -1 : 1)).map(([order]) => order);
  const rounds: ToteRoute[][] = [];
  for (let start = 0; start < orders.length; start += Math.max(1, totes)) {
    rounds.push(
      orders.slice(start, start + Math.max(1, totes)).map((order, index) => ({
        tote: index + 1,
        orders: [order],
        tasks: [...(byOrder.get(order) ?? [])].sort((a, b) => a.sequence - b.sequence),
      })),
    );
  }
  return rounds;
}

/** Locations a round visits, each once, in walk order. */
export function roundStops(round: readonly ToteRoute[]): string[] {
  const stops = round.flatMap((route) => route.tasks).sort((a, b) => a.sequence - b.sequence || (a.location < b.location ? -1 : 1));
  return [...new Set(stops.map((task) => task.location))];
}
