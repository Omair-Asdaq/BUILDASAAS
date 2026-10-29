import { spec } from '../registry/names.js';
import type { Edge, Resolution } from './types.js';

export const ROOT = 'root';

/** The package name in `name@version` (scoped names keep their leading `@`). */
export function nameOf(specText: string): string {
  const at = specText.lastIndexOf('@');
  return at <= 0 ? specText : specText.slice(0, at);
}

/** The nodes each node requires (`root` or `name@version` to `name@version`), sorted; peers only when asked. */
export function children(resolution: Resolution, includePeers = false): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const edge of resolution.edges) {
    if (edge.kind === 'peer' && !includePeers) {
      continue;
    }
    const version = resolution.packages[edge.to];
    if (version === undefined) {
      continue;
    }
    const list = out.get(edge.from) ?? [];
    const target = spec(edge.to, version);
    if (!list.includes(target)) {
      list.push(target);
    }
    out.set(edge.from, list);
  }
  for (const list of out.values()) {
    list.sort();
  }
  return out;
}

/** The edges into each package, by package name. */
export function incoming(resolution: Resolution): Map<string, Edge[]> {
  const out = new Map<string, Edge[]>();
  for (const edge of resolution.edges) {
    const list = out.get(edge.to) ?? [];
    list.push(edge);
    out.set(edge.to, list);
  }
  return out;
}

/** The fewest requirements from the root to each package (peers aside); packages the root cannot reach are absent. */
export function depths(resolution: Resolution): Map<string, number> {
  const kids = children(resolution);
  const out = new Map<string, number>();
  let frontier = [ROOT];
  let depth = 0;
  while (frontier.length > 0) {
    depth += 1;
    const next: string[] = [];
    for (const node of frontier) {
      for (const child of kids.get(node) ?? []) {
        const name = nameOf(child);
        if (!out.has(name)) {
          out.set(name, depth);
          next.push(child);
        }
      }
    }
    frontier = next;
  }
  return out;
}
