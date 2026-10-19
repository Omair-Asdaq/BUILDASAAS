// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export class CycleError extends Error {
  constructor(readonly cycle: string[]) {
    super(`dependency cycle: ${cycle.join(' -> ')}`);
    this.name = 'CycleError';
  }
}

function graphOf(deps: Readonly<Record<string, readonly string[]>>): Map<string, string[]> {
  const graph = new Map<string, string[]>();
  for (const [name, needs] of Object.entries(deps)) {
    graph.set(name, [...new Set(needs)]);
    for (const need of needs) {
      if (!graph.has(need) && !(need in deps)) {
        graph.set(need, []);
      }
    }
  }
  return graph;
}

function findCycle(graph: Map<string, string[]>, remaining: Set<string>): string[] {
  const sorted = [...remaining].sort();
  for (const start of sorted) {
    const path: string[] = [start];
    const visited = new Set<string>();
    const search = (node: string): boolean => {
      for (const next of [...(graph.get(node) ?? [])].sort()) {
        if (!remaining.has(next)) {
          continue;
        }
        if (next === start) {
          path.push(start);
          return true;
        }
        if (visited.has(next) || next < start) {
          continue;
        }
        visited.add(next);
        path.push(next);
        if (search(next)) {
          return true;
        }
        path.pop();
      }
      return false;
    };
    if (search(start)) {
      return path;
    }
  }
  return sorted.slice(0, 1);
}

export function buildOrder(deps: Readonly<Record<string, readonly string[]>>): string[] {
  const graph = graphOf(deps);
  const waiting = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const [name, needs] of graph) {
    waiting.set(name, needs.length);
    for (const need of needs) {
      dependents.set(need, [...(dependents.get(need) ?? []), name]);
    }
  }
  const ready = [...graph.keys()].filter((name) => waiting.get(name) === 0);
  const order: string[] = [];
  while (ready.length > 0) {
    ready.sort();
    const next = ready.shift() as string;
    order.push(next);
    for (const dependent of dependents.get(next) ?? []) {
      const left = (waiting.get(dependent) ?? 0) - 1;
      waiting.set(dependent, left);
      if (left === 0) {
        ready.push(dependent);
      }
    }
  }
  if (order.length < graph.size) {
    const placed = new Set(order);
    const remaining = new Set([...graph.keys()].filter((name) => !placed.has(name)));
    throw new CycleError(findCycle(graph, remaining));
  }
  return order;
}
