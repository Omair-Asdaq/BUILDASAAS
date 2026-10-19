import { AccessError } from './errors.js';
import type { Permission } from './permissions.js';
import { permissionsOf } from './roles.js';
import type { Directory } from './store.js';

export interface AccessRequest {
  orgId: string;
  userId: string;
  permission: Permission;
  /** Asks about one of the organisation's projects, where a project grant adds to the member's role. */
  projectId?: string;
}

/**
 * Everything a user may do in an organisation — their role's permissions — or on one of its projects, where a
 * role granted on that project adds its own. Custom roles are resolved through what they inherit. A user who is
 * not a member may do nothing.
 */
export function effectivePermissions(
  dir: Directory,
  orgId: string,
  userId: string,
  projectId?: string,
): Set<Permission> {
  const member = dir.member(orgId, userId);
  if (member === undefined) {
    return new Set();
  }
  const held = new Set(permissionsOf(dir, orgId, member.role));
  if (projectId !== undefined && dir.projects.get(projectId)?.orgId === orgId) {
    const grant = dir.grant(projectId, userId);
    if (grant !== undefined) {
      for (const permission of permissionsOf(dir, orgId, grant.role)) {
        held.add(permission);
      }
    }
  }
  return held;
}

export function can(dir: Directory, request: AccessRequest): boolean {
  return effectivePermissions(dir, request.orgId, request.userId, request.projectId).has(
    request.permission,
  );
}

/** `not_member` for someone outside the organisation, `forbidden` for a member without the permission. */
export function assertCan(dir: Directory, request: AccessRequest): void {
  if (dir.member(request.orgId, request.userId) === undefined) {
    throw new AccessError('not_member', `${request.userId} is not a member of ${request.orgId}`);
  }
  if (!can(dir, request)) {
    throw new AccessError('forbidden', `${request.userId} may not ${request.permission}`);
  }
}
