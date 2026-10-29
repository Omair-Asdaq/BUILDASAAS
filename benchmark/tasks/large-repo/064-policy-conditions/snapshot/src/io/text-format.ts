import type { Policy } from '../store/policy.js';

/** The policy as a readable text listing: roles, groups, the resource tree, bindings. For reviews by email. */
export function policyText(policy: Policy): string {
  const lines: string[] = ['roles:'];
  for (const role of policy.roles.list()) {
    const inherits = role.inherits.length === 0 ? '' : ` (+ ${role.inherits.join(', ')})`;
    lines.push(`  ${role.name}: ${role.permissions.join(' ') || '-'}${inherits}`);
  }
  lines.push('groups:');
  for (const group of policy.directory.groups()) {
    lines.push(`  ${group.id}: ${group.members.map((member) => (member.kind === 'group' ? `@${member.id}` : member.id)).join(' ') || '-'}`);
  }
  lines.push('resources:');
  for (const resource of policy.resources.list()) {
    const depth = policy.resources.ancestors(resource.id).length - 1;
    lines.push(`  ${'  '.repeat(depth)}${resource.id} [${resource.type}]`);
  }
  lines.push('bindings:');
  for (const binding of policy.bindings()) {
    const subject = binding.subject.kind === 'group' ? `@${binding.subject.id}` : binding.subject.id;
    lines.push(`  ${binding.id}: ${binding.role} -> ${subject} on ${binding.scope}${binding.expiresAt === null ? '' : ` until ${binding.expiresAt}`}`);
  }
  return lines.join('\n');
}
