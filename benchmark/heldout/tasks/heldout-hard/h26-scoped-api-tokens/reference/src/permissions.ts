import { ApiError } from './errors.js';

/** Every permission: a resource and an action on it (README, "Permissions"). */
export const PERMISSIONS = [
  'projects:read',
  'projects:write',
  'projects:admin',
  'members:read',
  'members:admin',
  'billing:read',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const ROLES = ['viewer', 'member', 'admin'] as const;

export type Role = (typeof ROLES)[number];

/** What each role holds. A permission allows the actions below it, so a role lists only its highest per resource. */
export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  viewer: ['projects:read', 'members:read'],
  member: ['projects:write', 'members:read'],
  admin: ['projects:admin', 'members:admin', 'billing:read'],
};

const ACTION_RANK: Readonly<Record<string, number>> = { read: 1, write: 2, admin: 3 };

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export function isPermission(value: unknown): value is Permission {
  return typeof value === 'string' && (PERMISSIONS as readonly string[]).includes(value);
}

/** Whether holding `held` allows `needed`: the same resource, and an action at or above the one needed. */
export function allows(held: Permission, needed: Permission): boolean {
  const [heldResource, heldAction] = held.split(':');
  const [neededResource, neededAction] = needed.split(':');
  return (
    heldResource === neededResource &&
    (ACTION_RANK[heldAction ?? ''] ?? 0) >= (ACTION_RANK[neededAction ?? ''] ?? Number.POSITIVE_INFINITY)
  );
}

/** Whether a role allows a permission. */
export function roleAllows(role: Role, needed: Permission): boolean {
  return ROLE_PERMISSIONS[role].some((held) => allows(held, needed));
}

/** A token's scopes as a request gives them: a non-empty list of permissions, each kept once, in order. */
export function checkScopes(scopes: unknown): Permission[] {
  if (!Array.isArray(scopes) || scopes.length === 0) {
    throw new ApiError('invalid_input', 'scopes is a non-empty list of permissions');
  }
  const unknown = scopes.filter((scope) => !isPermission(scope));
  if (unknown.length > 0) {
    throw new ApiError('invalid_input', `not a permission: ${unknown.map((scope) => JSON.stringify(scope)).join(', ')}`);
  }
  return [...new Set(scopes as Permission[])];
}
