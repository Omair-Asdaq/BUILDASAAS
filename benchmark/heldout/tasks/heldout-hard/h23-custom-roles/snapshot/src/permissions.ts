/** Every permission the library checks, in catalogue order. */
export const PERMISSIONS = [
  'project.read',
  'project.write',
  'project.delete',
  'members.read',
  'members.invite',
  'members.remove',
  'roles.manage',
  'reports.export',
  'billing.read',
  'billing.manage',
  'org.delete',
  'org.transfer',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}

/** The permissions only the built-in owner role holds (SECURITY.md, rule 2). */
export const OWNER_ONLY: readonly Permission[] = ['org.delete', 'org.transfer'];

/** The permissions given, once each, in catalogue order. */
export function sortPermissions(permissions: Iterable<Permission>): Permission[] {
  const given = new Set(permissions);
  return PERMISSIONS.filter((permission) => given.has(permission));
}

/** Which of `permissions` are owner-only. */
export function ownerOnlyIn(permissions: Iterable<Permission>): Permission[] {
  return sortPermissions([...permissions].filter((permission) => OWNER_ONLY.includes(permission)));
}
