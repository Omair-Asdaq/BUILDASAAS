import { cycleNodes } from './cycles.js';

/**
 * The formula cells a change reaches: those among `changed`, and every formula cell that reads one of them,
 * directly or through others. Breadth-first, so a long chain cannot overflow the stack.
 */
export function affectedBy(changed: Iterable<string>, dependents: (cell: string) => Iterable<string>, isFormula: (cell: string) => boolean): Set<string> {
  const out = new Set<string>();
  const seen = new Set<string>();
  const queue: string[] = [];
  for (const cell of changed) {
    if (!seen.has(cell)) {
      seen.add(cell);
      queue.push(cell);
    }
  }
  for (let index = 0; index < queue.length; index += 1) {
    const cell = queue[index] as string;
    if (isFormula(cell)) {
      out.add(cell);
    }
    for (const dependent of dependents(cell)) {
      if (!seen.has(dependent)) {
        seen.add(dependent);
        queue.push(dependent);
      }
    }
  }
  return out;
}

/** A binary heap of cells, smallest rank on top. */
class RankHeap {
  private readonly items: string[] = [];

  constructor(private readonly rank: (cell: string) => number) {}

  get size(): number {
    return this.items.length;
  }

  push(cell: string): void {
    const items = this.items;
    items.push(cell);
    let index = items.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (this.rank(items[parent] as string) <= this.rank(cell)) {
        break;
      }
      items[index] = items[parent] as string;
      index = parent;
    }
    items[index] = cell;
  }

  pop(): string {
    const items = this.items;
    const top = items[0] as string;
    const last = items.pop() as string;
    if (items.length > 0) {
      let index = 0;
      for (;;) {
        const left = index * 2 + 1;
        const right = left + 1;
        let smallest = index;
        const rankOf = (at: number) => this.rank(at === index ? last : (items[at] as string));
        if (left < items.length && rankOf(left) < rankOf(smallest)) {
          smallest = left;
        }
        if (right < items.length && rankOf(right) < rankOf(smallest)) {
          smallest = right;
        }
        if (smallest === index) {
          break;
        }
        items[index] = items[smallest] as string;
        index = smallest;
      }
      items[index] = last;
    }
    return top;
  }
}

export interface Schedule {
  /** The cells to evaluate, in order. */
  readonly order: readonly string[];
  /** The cells on a cycle, by rank: they are not evaluated. */
  readonly cycles: readonly string[];
}

/**
 * The order to evaluate `cells` in: each after its precedents among them, and among the cells ready, the
 * lowest `rank` first. Cells on a cycle among them are left out of the order and listed as cycles; a cell
 * reading one waits for nothing from it.
 */
export function schedule(cells: ReadonlySet<string>, precedents: (cell: string) => readonly string[], rank: (cell: string) => number): Schedule {
  const within = new Map<string, readonly string[]>();
  for (const cell of cells) {
    within.set(
      cell,
      precedents(cell).filter((precedent) => cells.has(precedent)),
    );
  }
  const cycles = cycleNodes(cells, (cell) => within.get(cell) ?? []);
  const waiting = new Map<string, number>();
  const readers = new Map<string, string[]>();
  for (const cell of cells) {
    if (cycles.has(cell)) {
      continue;
    }
    let count = 0;
    for (const precedent of within.get(cell) ?? []) {
      if (cycles.has(precedent)) {
        continue;
      }
      count += 1;
      const list = readers.get(precedent);
      if (list === undefined) {
        readers.set(precedent, [cell]);
      } else {
        list.push(cell);
      }
    }
    waiting.set(cell, count);
  }
  const ready = new RankHeap(rank);
  for (const [cell, count] of waiting) {
    if (count === 0) {
      ready.push(cell);
    }
  }
  const order: string[] = [];
  while (ready.size > 0) {
    const cell = ready.pop();
    order.push(cell);
    for (const reader of readers.get(cell) ?? []) {
      const left = (waiting.get(reader) ?? 0) - 1;
      waiting.set(reader, left);
      if (left === 0) {
        ready.push(reader);
      }
    }
  }
  return { order, cycles: [...cycles].sort((a, b) => rank(a) - rank(b)) };
}
