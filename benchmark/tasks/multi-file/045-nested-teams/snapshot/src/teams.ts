import { AccessError } from './errors.js';
import { assertId, byId } from './ids.js';

export interface Team {
  readonly id: string;
  readonly name: string;
  /** The direct members' user ids, sorted. */
  readonly members: readonly string[];
}

interface TeamRecord {
  name: string;
  members: Set<string>;
}

/** Teams and their direct members. */
export class TeamDirectory {
  private readonly teams = new Map<string, TeamRecord>();

  create(id: string, name: string): Team {
    assertId('team', id);
    if (this.teams.has(id)) {
      throw new AccessError('duplicate', `team '${id}' already exists`);
    }
    if (name.trim() === '') {
      throw new AccessError('invalid_name', 'a team needs a name');
    }
    this.teams.set(id, { name: name.trim(), members: new Set() });
    return this.get(id);
  }

  has(id: string): boolean {
    return this.teams.has(id);
  }

  get(id: string): Team {
    const record = this.record(id);
    return { id, name: record.name, members: [...record.members].sort(byId) };
  }

  addMember(teamId: string, userId: string): void {
    this.record(teamId).members.add(userId);
  }

  removeMember(teamId: string, userId: string): void {
    if (!this.record(teamId).members.delete(userId)) {
      throw new AccessError('not_a_member', `${userId} is not a member of team '${teamId}'`);
    }
  }

  /** The team's direct members, sorted. */
  members(teamId: string): string[] {
    return [...this.get(teamId).members];
  }

  /** The teams a user is a direct member of, sorted. */
  teamsOf(userId: string): string[] {
    return [...this.teams.entries()]
      .filter(([, record]) => record.members.has(userId))
      .map(([id]) => id)
      .sort(byId);
  }

  delete(teamId: string): void {
    this.record(teamId);
    this.teams.delete(teamId);
  }

  list(): Team[] {
    return [...this.teams.keys()].sort(byId).map((id) => this.get(id));
  }

  private record(id: string): TeamRecord {
    const record = this.teams.get(id);
    if (record === undefined) {
      throw new AccessError('unknown_team', `there is no team '${id}'`);
    }
    return record;
  }
}
