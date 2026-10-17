import type { Authorizer } from '../engine/authorizer.js';
import { isActive } from '../model/bindings.js';
import { formatPermission, parsePermission } from '../model/permission.js';

/** The resources a user may do `action` on, parents before children; `type` narrows them to one type. */
export function accessibleResources(authorizer: Authorizer, principal: string, action: string, type?: string): string[] {
  return authorizer.policy.resources
    .list()
    .filter((resource) => type === undefined || resource.type === type)
    .filter((resource) => authorizer.check(principal, action, resource.id).allowed)
    .map((resource) => resource.id);
}

/** The users who may do `action` on a resource, sorted. */
export function whoCan(authorizer: Authorizer, action: string, resource: string): string[] {
  return authorizer.policy.directory
    .users()
    .filter((user) => authorizer.check(user.id, action, resource).allowed)
    .map((user) => user.id);
}

/** Every permission pattern a user holds on a resource through active bindings, each once, sorted. */
export function effectivePermissions(authorizer: Authorizer, principal: string, resource: string, now: number): string[] {
  const policy = authorizer.policy;
  if (!policy.directory.hasUser(principal) || policy.directory.user(principal).disabled) {
    return [];
  }
  const out = new Set<string>();
  for (const binding of authorizer.reaching(principal, resource)) {
    if (isActive(binding, now)) {
      for (const permission of policy.roles.permissionsOf(binding.role)) {
        out.add(formatPermission(parsePermission(permission)));
      }
    }
  }
  return [...out].sort();
}
