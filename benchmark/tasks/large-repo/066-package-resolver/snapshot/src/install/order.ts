import { spec } from '../registry/names.js';
import type { Resolution } from '../resolve/types.js';

/**
 * The order to install packages in: every package after the packages it depends on, ties by name. A cycle
 * is broken at its alphabetically first package.
 */
export function installOrder(resolution: Resolution): string[] {
  const names = Object.keys(resolution.packages).sort();
  const deps = new Map<string, Set<string>>(names.map((name) => [name, new Set<string>()]));
  for (const edge of resolution.edges) {
    if (edge.from === 'root' || edge.kind === 'peer') {
      continue;
    }
    const fromName = edge.from.slice(0, edge.from.lastIndexOf('@'));
    if (fromName !== edge.to) {
      deps.get(fromName)?.add(edge.to);
    }
  }
  const done = new Set<string>();
  const out: string[] = [];
  while (out.length < names.length) {
    const ready = names.filter((name) => !done.has(name) && [...(deps.get(name) ?? [])].every((dep) => done.has(dep)));
    const next = ready[0] ?? names.find((name) => !done.has(name)) as string;
    done.add(next);
    out.push(spec(next, resolution.packages[next] ?? ''));
  }
  return out;
}
