import type { RoleInput } from './roles.js';

/** Roles most organisations start with; `defineRole` each in order (later ones inherit earlier ones). */
export const STANDARD_ROLES: readonly RoleInput[] = [
  { name: 'viewer', description: 'reads anything in scope', permissions: ['*:read'] },
  { name: 'commenter', description: 'reads and comments', permissions: ['*:comment'], inherits: ['viewer'] },
  { name: 'editor', description: 'changes content', permissions: ['*:write', '*:create'], inherits: ['commenter'] },
  { name: 'auditor', description: 'reads, and sees who can do what', permissions: ['*:audit'], inherits: ['viewer'] },
  { name: 'admin', description: 'manages access', permissions: ['*:admin', '*:delete'], inherits: ['editor', 'auditor'] },
];

/** A role limited to one resource type: `typed('document', 'editor', ['read', 'write'])`. */
export function typedRole(type: string, name: string, actions: readonly string[]): RoleInput {
  return { name: `${type}-${name}`, description: `${actions.join(', ')} on ${type}s`, permissions: actions.map((action) => `${type}:${action}`) };
}
