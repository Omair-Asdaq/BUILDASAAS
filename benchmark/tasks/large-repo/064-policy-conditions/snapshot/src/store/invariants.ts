import type { Policy } from './policy.js';

/**
 * Checks what the policy should never break: every binding's role, subject and scope exist; every group
 * member exists; no group holds itself; every resource's parent exists. An empty list means all is well.
 */
export function invariantViolations(policy: Policy): string[] {
  const out: string[] = [];
  for (const binding of policy.bindings()) {
    if (!policy.roles.has(binding.role)) {
      out.push(`${binding.id}: role ${binding.role} does not exist`);
    }
    if (!policy.directory.hasSubject(binding.subject)) {
      out.push(`${binding.id}: ${binding.subject.kind} ${binding.subject.id} does not exist`);
    }
    if (!policy.resources.has(binding.scope)) {
      out.push(`${binding.id}: scope ${binding.scope} does not exist`);
    }
  }
  for (const group of policy.directory.groups()) {
    for (const member of group.members) {
      if (!policy.directory.hasSubject(member)) {
        out.push(`group ${group.id}: member ${member.kind} ${member.id} does not exist`);
      }
    }
    const stack = group.members.filter((member) => member.kind === 'group').map((member) => member.id);
    const seen = new Set<string>();
    while (stack.length > 0) {
      const id = stack.pop() as string;
      if (id === group.id) {
        out.push(`group ${group.id} holds itself`);
        break;
      }
      if (seen.has(id) || !policy.directory.hasGroup(id)) {
        continue;
      }
      seen.add(id);
      stack.push(...policy.directory.group(id).members.filter((member) => member.kind === 'group').map((member) => member.id));
    }
  }
  for (const resource of policy.resources.list()) {
    if (resource.parent !== null && !policy.resources.has(resource.parent)) {
      out.push(`resource ${resource.id}: parent ${resource.parent} does not exist`);
    }
  }
  return out;
}
