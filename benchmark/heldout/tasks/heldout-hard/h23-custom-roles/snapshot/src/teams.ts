import type { AuditLog } from './audit.js';
import { AccessError } from './errors.js';
import type { OrgService } from './org.js';
import { assertCan } from './policy.js';
import type { Directory } from './store.js';

export interface Team {
  readonly id: string;
  readonly orgId: string;
  name: string;
  /** User ids, sorted. */
  members: string[];
}

const TEAM_NAME = /^[A-Za-z][A-Za-z0-9 -]{1,39}$/;

/**
 * Named groups of an organisation's members, to grant a role on a project to many at once. A team holds no
 * permissions of its own: every grant it makes is an ordinary project grant, checked as one.
 */
export class TeamService {
  private readonly teams = new Map<string, Team>();

  constructor(
    private readonly dir: Directory,
    private readonly orgs: OrgService,
    private readonly audit: AuditLog,
  ) {}

  create(orgId: string, actor: string, name: string): Team {
    assertCan(this.dir, { orgId, userId: actor, permission: 'members.invite' });
    const teamName = this.requireName(orgId, name);
    const team: Team = { id: this.dir.nextId('team'), orgId, name: teamName, members: [] };
    this.teams.set(team.id, team);
    this.audit.record(actor, 'team.created', team.id, teamName);
    return this.copy(team);
  }

  rename(orgId: string, actor: string, teamId: string, name: string): Team {
    assertCan(this.dir, { orgId, userId: actor, permission: 'members.invite' });
    const team = this.require(orgId, teamId);
    team.name = this.requireName(orgId, name, team.id);
    this.audit.record(actor, 'team.renamed', team.id, team.name);
    return this.copy(team);
  }

  addMember(orgId: string, actor: string, teamId: string, userId: string): Team {
    assertCan(this.dir, { orgId, userId: actor, permission: 'members.invite' });
    const team = this.require(orgId, teamId);
    if (this.dir.member(orgId, userId) === undefined) {
      throw new AccessError('not_member', `${userId} is not a member of ${orgId}`);
    }
    if (!team.members.includes(userId)) {
      team.members = [...team.members, userId].sort();
      this.audit.record(actor, 'team.member_added', team.id, userId);
    }
    return this.copy(team);
  }

  removeMember(orgId: string, actor: string, teamId: string, userId: string): Team {
    assertCan(this.dir, { orgId, userId: actor, permission: 'members.remove' });
    const team = this.require(orgId, teamId);
    if (team.members.includes(userId)) {
      team.members = team.members.filter((member) => member !== userId);
      this.audit.record(actor, 'team.member_removed', team.id, userId);
    }
    return this.copy(team);
  }

  /**
   * Grants every member of the team, who is still a member of the organisation, the role on the project, and
   * returns who was granted it. Every grant has the same actor and role, so a refusal comes at the first grant,
   * before any is made.
   */
  grantProject(orgId: string, actor: string, teamId: string, projectId: string, role: string): string[] {
    const team = this.require(orgId, teamId);
    const granted: string[] = [];
    for (const userId of team.members) {
      if (this.dir.member(orgId, userId) === undefined) {
        continue;
      }
      this.orgs.grantProject(orgId, actor, projectId, userId, role);
      granted.push(userId);
    }
    return granted;
  }

  /** The organisation's teams, by name. */
  list(orgId: string): Team[] {
    return [...this.teams.values()]
      .filter((team) => team.orgId === orgId)
      .sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1))
      .map((team) => this.copy(team));
  }

  private requireName(orgId: string, name: string, except?: string): string {
    const trimmed = name.trim();
    if (!TEAM_NAME.test(trimmed)) {
      throw new AccessError('invalid_input', `not a team name: ${name}`);
    }
    const taken = this.list(orgId).some(
      (team) => team.id !== except && team.name.toLowerCase() === trimmed.toLowerCase(),
    );
    if (taken) {
      throw new AccessError('duplicate', `${orgId} already has a team named ${trimmed}`);
    }
    return trimmed;
  }

  private require(orgId: string, teamId: string): Team {
    const team = this.teams.get(teamId);
    if (team === undefined || team.orgId !== orgId) {
      throw new AccessError('not_found', `no team ${teamId} in ${orgId}`);
    }
    return team;
  }

  private copy(team: Team): Team {
    return { ...team, members: [...team.members] };
  }
}
