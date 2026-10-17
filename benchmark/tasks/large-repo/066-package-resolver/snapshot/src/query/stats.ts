import type { EdgeKind, Resolution } from '../resolve/types.js';
import { depths, nameOf } from '../resolve/graph.js';

export interface GraphStats {
  readonly packages: number;
  readonly direct: number;
  readonly edges: Readonly<Record<EdgeKind, number>>;
  /** The longest of the shortest paths from the root. */
  readonly maxDepth: number;
  /** The packages the most chosen versions require, at most five, most first, then by name. */
  readonly mostRequired: readonly { readonly name: string; readonly dependents: number }[];
  /** Groups of packages that require each other (peers aside), each sorted, groups sorted. */
  readonly cycles: readonly (readonly string[])[];
}

/** Tarjan's strongly connected components over package names. */
function components(nodes: readonly string[], next: Map<string, Set<string>>): string[][] {
  let counter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const out: string[][] = [];
  const connect = (node: string) => {
    index.set(node, counter);
    low.set(node, counter);
    counter += 1;
    stack.push(node);
    onStack.add(node);
    for (const target of next.get(node) ?? []) {
      if (!index.has(target)) {
        connect(target);
        low.set(node, Math.min(low.get(node) as number, low.get(target) as number));
      } else if (onStack.has(target)) {
        low.set(node, Math.min(low.get(node) as number, index.get(target) as number));
      }
    }
    if (low.get(node) === index.get(node)) {
      const group: string[] = [];
      let member: string;
      do {
        member = stack.pop() as string;
        onStack.delete(member);
        group.push(member);
      } while (member !== node);
      out.push(group);
    }
  };
  for (const node of nodes) {
    if (!index.has(node)) {
      connect(node);
    }
  }
  return out;
}

export function graphStats(resolution: Resolution): GraphStats {
  const names = Object.keys(resolution.packages).sort();
  const edges: Record<EdgeKind, number> = { prod: 0, dev: 0, optional: 0, peer: 0 };
  const next = new Map<string, Set<string>>();
  const dependents = new Map<string, Set<string>>();
  for (const edge of resolution.edges) {
    edges[edge.kind] += 1;
    if (edge.from === 'root' || edge.kind === 'peer') {
      continue;
    }
    const from = nameOf(edge.from);
    const targets = next.get(from) ?? new Set<string>();
    targets.add(edge.to);
    next.set(from, targets);
    const by = dependents.get(edge.to) ?? new Set<string>();
    by.add(from);
    dependents.set(edge.to, by);
  }
  const depth = depths(resolution);
  const cycles = components(names, next)
    .filter((group) => group.length > 1 || next.get(group[0] as string)?.has(group[0] as string) === true)
    .map((group) => group.sort())
    .sort((a, b) => (a.join() < b.join() ? -1 : 1));
  return {
    packages: names.length,
    direct: new Set(resolution.edges.filter((edge) => edge.from === 'root').map((edge) => edge.to)).size,
    edges,
    maxDepth: Math.max(0, ...depth.values()),
    mostRequired: [...dependents.entries()]
      .map(([name, by]) => ({ name, dependents: by.size }))
      .sort((a, b) => b.dependents - a.dependents || (a.name < b.name ? -1 : 1))
      .slice(0, 5),
    cycles,
  };
}
