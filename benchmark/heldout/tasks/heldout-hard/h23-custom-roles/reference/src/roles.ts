import { AccessError } from './errors.js';
import type { Permission } from './permissions.js';
import type { Directory } from './store.js';

export type BuiltInRole = 'viewer' | 'editor' | 'admin' | 'owner';

/** The built-in roles, lowest first. */
export const BUILT_IN_ROLES: readonly BuiltInRole[] = ['viewer', 'editor', 'admin', 'owner'];

const VIEWER: readonly Permission[] = ['project.read', 'members.read'];
const EDITOR: readonly Permission[] = [...VIEWER, 'project.write', 'reports.export'];
const ADMIN: readonly Permission[] = [
  ...EDITOR,
  'project.delete',
  'members.invite',
  'members.remove',
  'roles.manage',
  'billing.read',
];
const OWNER: readonly Permission[] = [...ADMIN, 'billing.manage', 'org.delete', 'org.transfer'];

const HOLDS: Readonly<Record<BuiltInRole, ReadonlySet<Permission>>> = {
  viewer: new Set(VIEWER),
  editor: new Set(EDITOR),
  admin: new Set(ADMIN),
  owner: new Set(OWNER),
};

export function isBuiltInRole(name: string): name is BuiltInRole {
  return (BUILT_IN_ROLES as readonly string[]).includes(name);
}

/** What a built-in role holds. Each holds everything the roles below it hold. */
export function builtInPermissions(role: BuiltInRole): ReadonlySet<Permission> {
  return HOLDS[role];
}

/**
 * The roles `role` inherits from, itself first and a built-in role last. `unknown_role` for a name that is not a
 * role of the organisation; `cycle` if the chain comes back on itself (definitions refuse that, so it is never
 * expected).
 */
export function inheritanceChain(dir: Directory, orgId: string, role: string): string[] {
  const chain: string[] = [];
  let current = role;
  for (;;) {
    if (chain.includes(current)) {
      throw new AccessError('cycle', `role ${role} inherits from itself`);
    }
    chain.push(current);
    if (isBuiltInRole(current)) {
      return chain;
    }
    const custom = dir.role(orgId, current);
    if (custom === undefined) {
      throw new AccessError('unknown_role', `unknown role: ${current}`);
    }
    current = custom.inherits;
  }
}

/** What the role named holds in the organisation: a built-in role's permissions, or a custom role's chain. */
export function permissionsOf(dir: Directory, orgId: string, role: string): ReadonlySet<Permission> {
  const held = new Set<Permission>();
  for (const name of inheritanceChain(dir, orgId, role)) {
    if (isBuiltInRole(name)) {
      for (const permission of builtInPermissions(name)) {
        held.add(permission);
      }
    } else {
      for (const permission of dir.role(orgId, name)?.adds ?? []) {
        held.add(permission);
      }
    }
  }
  return held;
}
