import type { Clock } from '../clock.js';
import { isActive } from '../model/bindings.js';
import { covers, parsePermission } from '../model/permission.js';
import type { Policy } from '../store/policy.js';

export type LintCode = 'root_wildcard' | 'empty_role' | 'redundant_binding' | 'expired_binding' | 'disabled_subject' | 'empty_group';

export interface LintWarning {
  readonly code: LintCode;
  readonly target: string;
  readonly message: string;
}

/** Things in a policy that are probably mistakes. None of them stops the policy working. */
export function lintPolicy(policy: Policy, clock: Clock): LintWarning[] {
  const out: LintWarning[] = [];
  const now = clock.now();
  for (const role of policy.roles.list()) {
    if (policy.roles.permissionsOf(role.name).length === 0) {
      out.push({ code: 'empty_role', target: role.name, message: `role ${role.name} grants nothing` });
    }
  }
  for (const group of policy.directory.groups()) {
    if (group.members.length === 0) {
      out.push({ code: 'empty_group', target: group.id, message: `group ${group.id} has no members` });
    }
  }
  const bindings = policy.bindings();
  for (const binding of bindings) {
    const scope = policy.resources.get(binding.scope);
    if (scope.parent === null && policy.roles.permissionsOf(binding.role).includes('*')) {
      out.push({ code: 'root_wildcard', target: binding.id, message: `${binding.id} grants every permission on the root ${scope.id}` });
    }
    if (!isActive(binding, now)) {
      out.push({ code: 'expired_binding', target: binding.id, message: `${binding.id} has expired` });
    }
    if (binding.subject.kind === 'user' && policy.directory.user(binding.subject.id).disabled) {
      out.push({ code: 'disabled_subject', target: binding.id, message: `${binding.id} names disabled user ${binding.subject.id}` });
    }
    const patterns = policy.roles.patternsOf(binding.role);
    const wider = bindings.find(
      (other) =>
        other.id !== binding.id &&
        other.subject.kind === binding.subject.kind &&
        other.subject.id === binding.subject.id &&
        other.expiresAt === null &&
        other.condition === null &&
        policy.resources.isWithin(binding.scope, other.scope) &&
        (other.scope !== binding.scope || other.createdAt < binding.createdAt) &&
        patterns.every((pattern) => policy.roles.patternsOf(other.role).some((general) => covers(general, pattern))),
    );
    if (wider !== undefined && patterns.length > 0) {
      out.push({ code: 'redundant_binding', target: binding.id, message: `${binding.id} grants nothing ${wider.id} does not` });
    }
  }
  return out;
}

/** Whether a permission written in a role is valid; for editors that check as people type. */
export function validPermission(text: string): boolean {
  try {
    parsePermission(text);
    return true;
  } catch {
    return false;
  }
}
