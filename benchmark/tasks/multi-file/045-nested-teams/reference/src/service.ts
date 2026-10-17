import { AuditLog } from './audit.js';
import { AccessError } from './errors.js';
import { GrantStore, type Grant, type Principal } from './grants.js';
import { accessList, decide, type AccessRow, type Decision, type PolicyContext } from './policy.js';
import { ResourceTree, type Resource, type ResourceKind } from './resources.js';
import { isAction, isRole } from './roles.js';
import { TeamDirectory, type Team } from './teams.js';
import { UserDirectory, type User } from './users.js';

export interface AccessServiceOptions {
  /** Milliseconds since the epoch, for audit entries. */
  readonly clock?: () => number;
}

/** The entry point the application calls. Every check is recorded in the audit log. */
export class AccessService implements PolicyContext {
  readonly users = new UserDirectory();
  readonly teams = new TeamDirectory();
  readonly resources = new ResourceTree();
  readonly grants = new GrantStore();
  readonly audit: AuditLog;

  constructor(options: AccessServiceOptions = {}) {
    this.audit = new AuditLog(options.clock ?? Date.now);
  }

  addUser(id: string, name: string): User {
    return this.users.add(id, name);
  }

  deactivateUser(id: string): void {
    this.users.deactivate(id);
  }

  createTeam(id: string, name: string): Team {
    return this.teams.create(id, name);
  }

  /** Puts a team inside another, or takes it out with `null`. */
  setParentTeam(teamId: string, parentTeamId: string | null): void {
    this.teams.setParent(teamId, parentTeamId);
  }

  /** Everyone in a team: its direct members and the members of its sub-teams, sorted. */
  everyone(teamId: string): string[] {
    return this.teams.everyone(teamId);
  }

  addMember(teamId: string, userId: string): void {
    this.users.get(userId);
    this.teams.addMember(teamId, userId);
  }

  removeMember(teamId: string, userId: string): void {
    this.teams.removeMember(teamId, userId);
  }

  /** Deletes a team that holds no teams, and every grant made to it. */
  deleteTeam(teamId: string): void {
    this.teams.get(teamId);
    if (this.teams.children(teamId).length > 0) {
      throw new AccessError('team_has_subteams', `team '${teamId}' still holds teams; move them out first`);
    }
    this.grants.removePrincipal({ kind: 'team', id: teamId });
    this.teams.delete(teamId);
  }

  addResource(id: string, kind: ResourceKind, name: string, parentId: string | null = null): Resource {
    return this.resources.add(id, kind, name, parentId);
  }

  /** Removes an empty resource and every grant made on it. */
  removeResource(id: string): void {
    this.resources.remove(id);
    this.grants.removeResource(id);
  }

  grant(resourceId: string, principal: Principal, role: string): Grant {
    this.resources.get(resourceId);
    if (principal.kind === 'user') {
      this.users.get(principal.id);
    } else {
      this.teams.get(principal.id);
    }
    if (!isRole(role)) {
      throw new AccessError('invalid_role', `'${role}' is not a role`);
    }
    return this.grants.grant(resourceId, principal, role);
  }

  revoke(resourceId: string, principal: Principal): boolean {
    return this.grants.revoke(resourceId, principal);
  }

  check(userId: string, action: string, resourceId: string): Decision {
    if (!isAction(action)) {
      throw new AccessError('invalid_action', `'${action}' is not an action`);
    }
    const decision = decide(this, userId, action, resourceId);
    this.audit.record(decision);
    return decision;
  }

  can(userId: string, action: string, resourceId: string): boolean {
    return this.check(userId, action, resourceId).allowed;
  }

  /** Who has a role on a resource, and through which grant. */
  accessList(resourceId: string): AccessRow[] {
    return accessList(this, resourceId);
  }
}
