/** Who is calling the API. */
export type Role = 'viewer' | 'operator' | 'admin';

/** What each role may do; a role may also do everything the roles below it may. */
const GRANTS: Readonly<Record<Role, readonly string[]>> = {
  viewer: ['read'],
  operator: ['read', 'start', 'signal', 'cancel'],
  admin: ['read', 'start', 'signal', 'cancel', 'operate', 'purge'],
};

export const ROLES: readonly Role[] = ['viewer', 'operator', 'admin'];

export function can(role: Role, action: string): boolean {
  return (GRANTS[role] ?? []).includes(action);
}

export function actionsOf(role: Role): string[] {
  return [...(GRANTS[role] ?? [])];
}
