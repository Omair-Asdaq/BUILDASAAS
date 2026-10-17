import { children, depths, ROOT } from '../resolve/graph.js';
import type { Resolution } from '../resolve/types.js';

export interface LayoutEntry {
  /** Where the package is unpacked: `node_modules/<name>`. */
  readonly path: string;
  readonly name: string;
  readonly version: string;
  /** The nodes whose requirements this entry serves (`root` or `name@version`), sorted. */
  readonly requiredBy: readonly string[];
  /** The fewest requirements from the root to it. */
  readonly depth: number;
}

/**
 * The node_modules layout. With one version per package, every package can be hoisted to the top, so the
 * layout is flat: one `node_modules/<name>` per package, sorted by path. A package the root does not reach
 * is left out (`orphans` names them).
 */
export function layout(resolution: Resolution): LayoutEntry[] {
  const depth = depths(resolution);
  const requiredBy = new Map<string, Set<string>>();
  for (const edge of resolution.edges) {
    if (edge.kind === 'peer') {
      continue;
    }
    const from = requiredBy.get(edge.to) ?? new Set<string>();
    from.add(edge.from);
    requiredBy.set(edge.to, from);
  }
  return Object.entries(resolution.packages)
    .filter(([name]) => depth.has(name))
    .map(([name, version]) => ({
      path: `node_modules/${name}`,
      name,
      version,
      requiredBy: [...(requiredBy.get(name) ?? [])].sort(),
      depth: depth.get(name) as number,
    }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function orphans(resolution: Resolution): string[] {
  const depth = depths(resolution);
  return Object.keys(resolution.packages)
    .filter((name) => !depth.has(name))
    .sort();
}

/**
 * `ls`: the tree from the root, children sorted. A package already shown is printed again with `deduped`
 * and not expanded; `maxDepth` limits how deep the tree goes (1 shows the root's requirements only).
 */
export function formatTree(rootLabel: string, resolution: Resolution, maxDepth = Number.POSITIVE_INFINITY): string {
  const kids = children(resolution);
  const lines = [rootLabel];
  const seen = new Set<string>();
  const visit = (node: string, prefix: string, level: number) => {
    const list = kids.get(node) ?? [];
    list.forEach((child, index) => {
      const last = index === list.length - 1;
      const repeated = seen.has(child);
      lines.push(`${prefix}${last ? '`-- ' : '+-- '}${child}${repeated ? ' deduped' : ''}`);
      if (repeated) {
        return;
      }
      seen.add(child);
      if (level + 1 < maxDepth) {
        visit(child, `${prefix}${last ? '    ' : '|   '}`, level + 1);
      }
    });
  };
  visit(ROOT, '', 0);
  return lines.join('\n');
}
