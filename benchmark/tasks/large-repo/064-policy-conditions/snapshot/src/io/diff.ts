import type { PolicyDocument } from './document.js';

export interface PolicyDiff {
  readonly roles: { readonly added: string[]; readonly removed: string[]; readonly changed: string[] };
  readonly users: { readonly added: string[]; readonly removed: string[]; readonly changed: string[] };
  readonly groups: { readonly added: string[]; readonly removed: string[]; readonly changed: string[] };
  readonly resources: { readonly added: string[]; readonly removed: string[]; readonly changed: string[] };
  readonly bindings: { readonly added: string[]; readonly removed: string[]; readonly changed: string[] };
}

function compare<T>(before: readonly T[], after: readonly T[], key: (item: T) => string): { added: string[]; removed: string[]; changed: string[] } {
  const was = new Map(before.map((item) => [key(item), JSON.stringify(item)]));
  const now = new Map(after.map((item) => [key(item), JSON.stringify(item)]));
  return {
    added: [...now.keys()].filter((id) => !was.has(id)).sort(),
    removed: [...was.keys()].filter((id) => !now.has(id)).sort(),
    changed: [...now.keys()].filter((id) => was.has(id) && was.get(id) !== now.get(id)).sort(),
  };
}

/** What changed between two policy documents, by kind and id. */
export function diffPolicies(before: PolicyDocument, after: PolicyDocument): PolicyDiff {
  return {
    roles: compare(before.roles, after.roles, (role) => role.name),
    users: compare(before.users, after.users, (user) => user.id),
    groups: compare(before.groups, after.groups, (group) => group.id),
    resources: compare(before.resources, after.resources, (resource) => resource.id),
    bindings: compare(before.bindings, after.bindings, (binding) => binding.id),
  };
}

export function isEmptyDiff(diff: PolicyDiff): boolean {
  return Object.values(diff).every((part) => part.added.length === 0 && part.removed.length === 0 && part.changed.length === 0);
}

/** The diff as lines: `+ binding b-4`, `- user cy`, `~ role editor`. */
export function formatDiff(diff: PolicyDiff): string {
  const lines: string[] = [];
  for (const [kind, part] of Object.entries(diff) as [string, PolicyDiff['roles']][]) {
    const noun = kind.replace(/s$/, '');
    lines.push(...part.added.map((id) => `+ ${noun} ${id}`), ...part.removed.map((id) => `- ${noun} ${id}`), ...part.changed.map((id) => `~ ${noun} ${id}`));
  }
  return lines.join('\n');
}
