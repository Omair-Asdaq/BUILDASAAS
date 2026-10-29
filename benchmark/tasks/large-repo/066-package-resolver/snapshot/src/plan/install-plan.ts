import { installOrder } from '../install/order.js';
import type { Lockfile } from '../lockfile/lockfile.js';
import { nameOf } from '../resolve/graph.js';
import type { Resolution } from '../resolve/types.js';

export type Action =
  | { readonly type: 'add'; readonly name: string; readonly version: string }
  | { readonly type: 'remove'; readonly name: string; readonly version: string }
  | { readonly type: 'update'; readonly name: string; readonly from: string; readonly to: string };

/** What installing `resolution` over the `before` lock does: removals first (by name), then additions and updates in install order. */
export function installPlan(before: Lockfile | null, resolution: Resolution): Action[] {
  const old = before?.packages ?? {};
  const removals: Action[] = Object.entries(old)
    .filter(([name]) => !(name in resolution.packages))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, entry]) => ({ type: 'remove', name, version: entry.version }));
  const changes: Action[] = [];
  for (const node of installOrder(resolution)) {
    const name = nameOf(node);
    const version = resolution.packages[name] as string;
    const previous = old[name];
    if (previous === undefined) {
      changes.push({ type: 'add', name, version });
    } else if (previous.version !== version) {
      changes.push({ type: 'update', name, from: previous.version, to: version });
    }
  }
  return [...removals, ...changes];
}

export function formatPlan(actions: readonly Action[]): string {
  return actions
    .map((action) => {
      switch (action.type) {
        case 'add':
          return `+ ${action.name}@${action.version}`;
        case 'remove':
          return `- ${action.name}@${action.version}`;
        case 'update':
          return `~ ${action.name} ${action.from} -> ${action.to}`;
      }
    })
    .join('\n');
}

/** `added 2, removed 1, updated 1`, leaving out the zeros, or `up to date`. */
export function summarizePlan(actions: readonly Action[]): string {
  const count = (type: Action['type']) => actions.filter((action) => action.type === type).length;
  const parts = [
    ['added', count('add')],
    ['removed', count('remove')],
    ['updated', count('update')],
  ]
    .filter(([, n]) => (n as number) > 0)
    .map(([word, n]) => `${word} ${n}`);
  return parts.length === 0 ? 'up to date' : parts.join(', ');
}
