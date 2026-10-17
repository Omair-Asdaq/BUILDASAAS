import { AccessError } from './errors.js';
import { assertId, byId } from './ids.js';

export interface Team {
  readonly id: string;
  readonly name: string;
  /** The direct members' user ids, sorted. */
  readonly members: readonly string[];
  /** The team this one sits inside, or `null`. */
  readonly parentId: string | null;
}

interface TeamRecord {
  name: string;
  members: Set<string>;
  parent: string | null;
}

/** Teams, their direct members, and the tree they form: a team sits inside at most one team. */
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
    this.teams.set(id, { name: name.trim(), members: new Set(), parent: null });
    return this.get(id);
  }

  has(id: string): boolean {
    return this.teams.has(id);
  }

  get(id: string): Team {
    const record = this.record(id);
    return { id, name: record.name, members: [...record.members].sort(byId), parentId: record.parent };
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

  /** The team's direct members and the members of every team below it, each once, sorted. */
  everyone(teamId: string): string[] {
    const found = new Set(this.record(teamId).members);
    for (const child of this.children(teamId)) {
      for (const userId of this.everyone(child)) {
        found.add(userId);
      }
    }
    return [...found].sort(byId);
  }

  /** The teams a user is a direct member of, sorted. */
  teamsOf(userId: string): string[] {
    return [...this.teams.entries()]
      .filter(([, record]) => record.members.has(userId))
      .map(([id]) => id)
      .sort(byId);
  }

  /** Puts a team inside another, or takes it out with `null`. A team can never end up inside itself. */
  setParent(teamId: string, parentId: string | null): void {
    const record = this.record(teamId);
    if (parentId !== null) {
      this.record(parentId);
      if (parentId === teamId || this.ancestors(parentId).includes(teamId)) {
        throw new AccessError('team_cycle', `team '${teamId}' cannot sit inside '${parentId}', which is inside it`);
      }
    }
    record.parent = parentId;
  }

  /** The teams above a team, from its parent upwards. */
  ancestors(teamId: string): string[] {
    const chain: string[] = [];
    let current = this.record(teamId).parent;
    while (current !== null) {
      chain.push(current);
      current = this.record(current).parent;
    }
    return chain;
  }

  /** The teams directly inside a team, sorted. */
  children(teamId: string): string[] {
    this.record(teamId);
    return [...this.teams.entries()]
      .filter(([, record]) => record.parent === teamId)
      .map(([id]) => id)
      .sort(byId);
  }

  delete(teamId: string): void {
    if (this.children(teamId).length > 0) {
      throw new AccessError('team_has_subteams', `team '${teamId}' still holds teams; move them out first`);
    }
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
