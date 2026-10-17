import type { Policy } from '../store/policy.js';

export interface PolicyLimits {
  /** Bindings on any one resource. */
  readonly bindingsPerScope: number;
  /** How deep groups may nest (a group in a group in a group is 3). */
  readonly groupDepth: number;
  /** How deep the resource tree may go. */
  readonly resourceDepth: number;
  readonly rolesPerPolicy: number;
}

export const DEFAULT_LIMITS: PolicyLimits = { bindingsPerScope: 200, groupDepth: 5, resourceDepth: 12, rolesPerPolicy: 100 };

export interface LimitBreach {
  readonly limit: keyof PolicyLimits;
  readonly target: string;
  readonly value: number;
  readonly max: number;
}

function groupDepth(policy: Policy, id: string, seen: Set<string> = new Set()): number {
  if (seen.has(id)) {
    return 0;
  }
  seen.add(id);
  const nested = policy.directory.group(id).members.filter((member) => member.kind === 'group');
  return 1 + Math.max(0, ...nested.map((member) => groupDepth(policy, member.id, new Set(seen))));
}

/** Where a policy has outgrown what keeps decisions fast and reviewable. */
export function checkLimits(policy: Policy, limits: PolicyLimits = DEFAULT_LIMITS): LimitBreach[] {
  const out: LimitBreach[] = [];
  const perScope = new Map<string, number>();
  for (const binding of policy.bindings()) {
    perScope.set(binding.scope, (perScope.get(binding.scope) ?? 0) + 1);
  }
  for (const [scope, count] of perScope) {
    if (count > limits.bindingsPerScope) {
      out.push({ limit: 'bindingsPerScope', target: scope, value: count, max: limits.bindingsPerScope });
    }
  }
  for (const group of policy.directory.groups()) {
    const depth = groupDepth(policy, group.id);
    if (depth > limits.groupDepth) {
      out.push({ limit: 'groupDepth', target: group.id, value: depth, max: limits.groupDepth });
    }
  }
  for (const resource of policy.resources.list()) {
    const depth = policy.resources.ancestors(resource.id).length;
    if (depth > limits.resourceDepth) {
      out.push({ limit: 'resourceDepth', target: resource.id, value: depth, max: limits.resourceDepth });
    }
  }
  const roles = policy.roles.list().length;
  if (roles > limits.rolesPerPolicy) {
    out.push({ limit: 'rolesPerPolicy', target: 'policy', value: roles, max: limits.rolesPerPolicy });
  }
  return out;
}
