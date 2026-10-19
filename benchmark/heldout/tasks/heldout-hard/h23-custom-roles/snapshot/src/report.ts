import type { Permission } from './permissions.js';
import { sortPermissions } from './permissions.js';
import { effectivePermissions } from './policy.js';
import type { Directory } from './store.js';

export interface AccessRow {
  userId: string;
  role: string;
  permissions: Permission[];
}

/** For an access review: every member, their role, and what they may do in the organisation. */
export function accessMatrix(dir: Directory, orgId: string): AccessRow[] {
  return dir.membersOf(orgId).map((member) => ({
    userId: member.userId,
    role: member.role,
    permissions: sortPermissions(effectivePermissions(dir, orgId, member.userId)),
  }));
}

/** Who may do `permission` in the organisation, or on one of its projects, by user id. */
export function whoCan(
  dir: Directory,
  orgId: string,
  permission: Permission,
  projectId?: string,
): string[] {
  return dir
    .membersOf(orgId)
    .filter((member) => effectivePermissions(dir, orgId, member.userId, projectId).has(permission))
    .map((member) => member.userId);
}

/** The project grants in an organisation, as `project/user: role` lines, sorted. */
export function grantLines(dir: Directory, orgId: string): string[] {
  return dir
    .grantsInOrg(orgId)
    .map((grant) => `${grant.projectId}/${grant.userId}: ${grant.role}`)
    .sort();
}
