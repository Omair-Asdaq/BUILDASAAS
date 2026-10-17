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

/** The grant a role comes from: the resource it was made on, to whom, and the teams it came through. */
export interface Via {
  readonly resourceId: string;
  readonly principal: Principal;
  /**
   * For a grant to a team: the teams from one the user is directly in, up to the granted team. For a
   * grant to the user: empty.
   */
  readonly through: readonly string[];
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

/**
 * Every team a user counts as a member of, with the chain that makes them one: from a team they are
 * directly in, up to that team. When there are several chains, the shortest wins, then the one starting
 * from the team whose id sorts first (`teamsOf` is sorted, and only a strictly shorter chain replaces one).
 */
export function teamChainsOf(context: PolicyContext, userId: string): Map<string, string[]> {
  const chains = new Map<string, string[]>();
  for (const direct of context.teams.teamsOf(userId)) {
    const upwards = [direct, ...context.teams.ancestors(direct)];
    upwards.forEach((teamId, index) => {
      const chain = upwards.slice(0, index + 1);
      const known = chains.get(teamId);
      if (known === undefined || chain.length < known.length) {
        chains.set(teamId, chain);
      }
    });
  }
  return chains;
}

/** The principals a user acts as: the user, then each team they count as a member of. */
export function principalsOf(context: PolicyContext, userId: string): Principal[] {
  const teams = [...teamChainsOf(context, userId).keys()].sort(byId).map((id): Principal => ({ kind: 'team', id }));
  return [{ kind: 'user', id: userId }, ...teams];
}

/** The user's role on a resource and the grant it comes from, or `null` when no grant reaches them. */
export function effectiveRole(context: PolicyContext, userId: string, resourceId: string): { role: Role; via: Via } | null {
  const chains = teamChainsOf(context, userId);
  const reaches = (principal: Principal): boolean =>
    principal.kind === 'user' ? principal.id === userId : chains.has(principal.id);
  const ancestry = context.resources.ancestry(resourceId);
  let best: Candidate | null = null;
  for (let distance = 0; distance < ancestry.length; distance += 1) {
    const resource = ancestry[distance];
    for (const grant of resource === undefined ? [] : context.grants.on(resource.id)) {
      const candidate = { grant, distance };
      if (reaches(grant.principal) && (best === null || outranks(candidate, best))) {
        best = candidate;
      }
    }
  }
  if (best === null) {
    return null;
  }
  const through = best.grant.principal.kind === 'user' ? [] : (chains.get(best.grant.principal.id) ?? []);
  return { role: best.grant.role, via: { resourceId: best.grant.resourceId, principal: best.grant.principal, through } };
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
 * Every active user with a role on a resource, sorted by user id: each user a grant on the resource or
 * above it reaches (a team's grant reaches everyone in the team and its sub-teams), with the role and the
 * `via` a check of that user would give.
 */
export function accessList(context: PolicyContext, resourceId: string): AccessRow[] {
  const reached = new Set<string>();
  for (const resource of context.resources.ancestry(resourceId)) {
    for (const grant of context.grants.on(resource.id)) {
      const users = grant.principal.kind === 'user' ? [grant.principal.id] : context.teams.everyone(grant.principal.id);
      for (const userId of users) {
        reached.add(userId);
      }
    }
  }
  const rows: AccessRow[] = [];
  for (const userId of [...reached].sort(byId)) {
    if (!context.users.isActive(userId)) {
      continue;
    }
    const found = effectiveRole(context, userId, resourceId);
    if (found !== null) {
      rows.push({ userId, role: found.role, via: found.via });
    }
  }
  return rows;
}
