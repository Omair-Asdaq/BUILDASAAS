import { AccessError } from './errors.js';
import type { Permission } from './permissions.js';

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

/** What the role named holds; `unknown_role` for a name that is not a role. */
export function permissionsOf(role: string): ReadonlySet<Permission> {
  if (!isBuiltInRole(role)) {
    throw new AccessError('unknown_role', `unknown role: ${role}`);
  }
  return builtInPermissions(role);
}
