import { principalKey, type Grant, type GrantStore, type Principal } from './grants.js';
import { byId } from './ids.js';
import type { ResourceTree } from './resources.js';
import { rank, roleAllows, type Action, type Role } from './roles.js';
import type { TeamDirectory } from './teams.js';
import type { UserDirectory } from './users.js';

export interface PolicyContext {
  readonly users: UserDirectory;
  readonly teams: TeamDirectory;
  readonly resources: ResourceTree;
  readonly grants: GrantStore;
}

/** The grant a role comes from: the resource it was made on, and to whom. */
export interface Via {
  readonly resourceId: string;
  readonly principal: Principal;
}

export interface Decision {
  readonly userId: string;
  readonly action: Action;
  readonly resourceId: string;
  readonly allowed: boolean;
  /** The user's role on the resource, or `null` when no grant reaches them. */
  readonly role: Role | null;
  readonly via: Via | null;
  /** True when the user is deactivated, which denies everything. */
  readonly inactive: boolean;
}

export interface AccessRow {
  readonly userId: string;
  readonly role: Role;
  readonly via: Via;
}

interface Candidate {
  readonly grant: Grant;
  /** 0 for a grant on the resource itself, 1 on its parent, and so on. */
  readonly distance: number;
}

/**
 * Whether grant `a` decides over grant `b` when both reach a user: the higher role; then the nearer
 * resource; then a grant to the user before a grant to a team; then the principal whose id sorts first.
 */
function outranks(a: Candidate, b: Candidate): boolean {
  if (a.grant.role !== b.grant.role) {
    return rank(a.grant.role) > rank(b.grant.role);
  }
  if (a.distance !== b.distance) {
    return a.distance < b.distance;
  }
  if (a.grant.principal.kind !== b.grant.principal.kind) {
    return a.grant.principal.kind === 'user';
  }
  return byId(a.grant.principal.id, b.grant.principal.id) < 0;
}

function viaOf(grant: Grant): Via {
  return { resourceId: grant.resourceId, principal: grant.principal };
}

/** The principals a user acts as: the user, then each team they are a member of. */
export function principalsOf(context: PolicyContext, userId: string): Principal[] {
  const teams = context.teams.teamsOf(userId).map((id): Principal => ({ kind: 'team', id }));
  return [{ kind: 'user', id: userId }, ...teams];
}

/** The user's role on a resource and the grant it comes from, or `null` when no grant reaches them. */
export function effectiveRole(context: PolicyContext, userId: string, resourceId: string): { role: Role; via: Via } | null {
  const keys = new Set(principalsOf(context, userId).map(principalKey));
  const ancestry = context.resources.ancestry(resourceId);
  let best: Candidate | null = null;
  for (let distance = 0; distance < ancestry.length; distance += 1) {
    const resource = ancestry[distance];
    for (const grant of resource === undefined ? [] : context.grants.on(resource.id)) {
      const candidate = { grant, distance };
      if (keys.has(principalKey(grant.principal)) && (best === null || outranks(candidate, best))) {
        best = candidate;
      }
    }
  }
  return best === null ? null : { role: best.grant.role, via: viaOf(best.grant) };
}

export function decide(context: PolicyContext, userId: string, action: Action, resourceId: string): Decision {
  context.resources.get(resourceId);
  const user = context.users.get(userId);
  if (!user.active) {
    return { userId, action, resourceId, allowed: false, role: null, via: null, inactive: true };
  }
  const found = effectiveRole(context, userId, resourceId);
  return {
    userId,
    action,
    resourceId,
    allowed: found !== null && roleAllows(found.role, action),
    role: found?.role ?? null,
    via: found?.via ?? null,
    inactive: false,
  };
}

/**
 * Every active user with a role on a resource, sorted by user id. Each grant on the resource or above it
 * reaches its user, or its team's members; per user, the grant `outranks` picks decides.
 */
export function accessList(context: PolicyContext, resourceId: string): AccessRow[] {
  const ancestry = context.resources.ancestry(resourceId);
  const best = new Map<string, Candidate>();
  for (let distance = 0; distance < ancestry.length; distance += 1) {
    const resource = ancestry[distance];
    for (const grant of resource === undefined ? [] : context.grants.on(resource.id)) {
      const reached = grant.principal.kind === 'user' ? [grant.principal.id] : context.teams.members(grant.principal.id);
      for (const userId of reached) {
        if (!context.users.isActive(userId)) {
          continue;
        }
        const candidate = { grant, distance };
        const current = best.get(userId);
        if (current === undefined || outranks(candidate, current)) {
          best.set(userId, candidate);
        }
      }
    }
  }
  return [...best.entries()]
    .sort(([a], [b]) => byId(a, b))
    .map(([userId, candidate]) => ({ userId, role: candidate.grant.role, via: viaOf(candidate.grant) }));
}
