import { PkgError } from '../errors.js';
import { spec } from '../registry/names.js';
import { children, ROOT } from '../resolve/graph.js';
import type { Resolution } from '../resolve/types.js';

const SEARCH_LIMIT = 5000;

/**
 * The ways the root reaches a package: paths of requirements (peers aside) from `root` to it that visit no
 * node twice, shortest first and then alphabetically, at most `limit` of them.
 */
export function why(resolution: Resolution, name: string, limit = 20): string[][] {
  const version = resolution.packages[name];
  if (version === undefined) {
    throw new PkgError('unknown_package', `${name} is not installed`);
  }
  const target = spec(name, version);
  const kids = children(resolution);
  const paths: string[][] = [];
  let steps = 0;
  const walk = (node: string, path: string[]) => {
    steps += 1;
    if (steps > SEARCH_LIMIT) {
      return;
    }
    if (node === target) {
      paths.push(path);
      return;
    }
    for (const child of kids.get(node) ?? []) {
      if (!path.includes(child)) {
        walk(child, [...path, child]);
      }
    }
  };
  walk(ROOT, [ROOT]);
  return paths
    .sort((a, b) => a.length - b.length || (a.join(' ') < b.join(' ') ? -1 : a.join(' ') > b.join(' ') ? 1 : 0))
    .slice(0, limit);
}

/** One line per path, the package first: `c@1.0.0 <- b@2.1.0 <- root`. */
export function formatWhy(paths: readonly (readonly string[])[]): string {
  return paths.map((path) => [...path].reverse().join(' <- ')).join('\n');
}

/** The packages only `name` keeps installed: removing it from the graph would leave them unreachable. */
export function dependentsOnly(resolution: Resolution, name: string): string[] {
  const kids = children(resolution);
  const banned = spec(name, resolution.packages[name] ?? '');
  const reached = new Set<string>();
  const queue = [ROOT];
  while (queue.length > 0) {
    const node = queue.shift() as string;
    for (const child of kids.get(node) ?? []) {
      if (child !== banned && !reached.has(child)) {
        reached.add(child);
        queue.push(child);
      }
    }
  }
  const all = new Set<string>();
  const from = [banned];
  while (from.length > 0) {
    const node = from.shift() as string;
    for (const child of kids.get(node) ?? []) {
      if (!all.has(child) && child !== banned) {
        all.add(child);
        from.push(child);
      }
    }
  }
  return [...all].filter((node) => !reached.has(node)).sort();
}
