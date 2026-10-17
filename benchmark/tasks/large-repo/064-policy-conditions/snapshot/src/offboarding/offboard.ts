import type { Policy } from '../store/policy.js';
import type { TokenStore } from '../tokens/tokens.js';

export interface OffboardReport {
  readonly user: string;
  readonly revokedBindings: string[];
  readonly revokedTokens: number;
  readonly leftGroups: string[];
  readonly transferred: { resource: string; to: string }[];
}

/**
 * Someone leaves: they are disabled (kept, for the audit trail), their own bindings and tokens are revoked,
 * they leave every group, and the resources they own pass to `successor`.
 */
export function offboard(policy: Policy, tokens: TokenStore | null, user: string, successor: string): OffboardReport {
  policy.directory.user(user);
  policy.directory.user(successor);
  const revokedBindings = policy.bindingsOf({ kind: 'user', id: user }).map((binding) => binding.id);
  for (const id of revokedBindings) {
    policy.unbind(id);
  }
  const leftGroups = policy.directory
    .groups()
    .filter((group) => group.members.some((member) => member.kind === 'user' && member.id === user))
    .map((group) => group.id);
  for (const group of leftGroups) {
    policy.removeMember(group, { kind: 'user', id: user });
  }
  const transferred: { resource: string; to: string }[] = [];
  for (const resource of policy.resources.list()) {
    if (resource.owner === user) {
      policy.resources.setOwner(resource.id, successor);
      transferred.push({ resource: resource.id, to: successor });
    }
  }
  policy.setDisabled(user, true);
  return { user, revokedBindings, revokedTokens: tokens?.revokeAll(user) ?? 0, leftGroups, transferred };
}
