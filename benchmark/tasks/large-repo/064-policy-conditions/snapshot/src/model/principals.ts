import { checkAttributes, mergeAttributes } from '../attributes.js';
import type { Attributes } from '../attributes.js';
import { AuthzError } from '../errors.js';
import { checkId } from './ids.js';

export interface User {
  readonly id: string;
  readonly name: string;
  attributes: Attributes;
  disabled: boolean;
}

export interface Group {
  readonly id: string;
  readonly name: string;
  readonly members: Subject[];
}

/** Who a binding names: one user, or every member of a group. */
export interface Subject {
  readonly kind: 'user' | 'group';
  readonly id: string;
}

export function subjectKey(subject: Subject): string {
  return `${subject.kind}:${subject.id}`;
}

export function sameSubject(a: Subject, b: Subject): boolean {
  return a.kind === b.kind && a.id === b.id;
}

/** Users and groups. Groups hold users and other groups; no group may contain itself. */
export class Directory {
  private readonly userMap = new Map<string, User>();
  private readonly groupMap = new Map<string, Group>();

  addUser(input: { id: string; name?: string; attributes?: Attributes }): User {
    const id = checkId('user', input.id);
    if (this.userMap.has(id)) {
      throw new AuthzError('duplicate', `user ${id} already exists`);
    }
    const user: User = { id, name: input.name ?? id, attributes: checkAttributes(input.attributes, `user ${id}`), disabled: false };
    this.userMap.set(id, user);
    return user;
  }

  user(id: string): User {
    const user = this.userMap.get(id);
    if (user === undefined) {
      throw new AuthzError('not_found', `no user ${id}`);
    }
    return user;
  }

  hasUser(id: string): boolean {
    return this.userMap.has(id);
  }

  users(): User[] {
    return [...this.userMap.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Changes some of a user's attributes; `null` removes one. */
  updateUser(id: string, patch: Attributes): User {
    const user = this.user(id);
    user.attributes = mergeAttributes(user.attributes, checkAttributes(patch, `user ${id}`));
    return user;
  }

  setDisabled(id: string, disabled: boolean): User {
    const user = this.user(id);
    user.disabled = disabled;
    return user;
  }

  /** Removes a user, and takes them out of every group. */
  removeUser(id: string): void {
    this.user(id);
    this.userMap.delete(id);
    for (const group of this.groupMap.values()) {
      this.dropMember(group, { kind: 'user', id });
    }
  }

  addGroup(input: { id: string; name?: string }): Group {
    const id = checkId('group', input.id);
    if (this.groupMap.has(id)) {
      throw new AuthzError('duplicate', `group ${id} already exists`);
    }
    const group: Group = { id, name: input.name ?? id, members: [] };
    this.groupMap.set(id, group);
    return group;
  }

  group(id: string): Group {
    const group = this.groupMap.get(id);
    if (group === undefined) {
      throw new AuthzError('not_found', `no group ${id}`);
    }
    return group;
  }

  hasGroup(id: string): boolean {
    return this.groupMap.has(id);
  }

  groups(): Group[] {
    return [...this.groupMap.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  hasSubject(subject: Subject): boolean {
    return subject.kind === 'user' ? this.userMap.has(subject.id) : this.groupMap.has(subject.id);
  }

  addMember(groupId: string, member: Subject): void {
    const group = this.group(groupId);
    if (!this.hasSubject(member)) {
      throw new AuthzError('not_found', `no ${member.kind} ${member.id}`);
    }
    if (member.kind === 'group' && (member.id === groupId || this.contains(member.id, groupId))) {
      throw new AuthzError('cycle', `group ${member.id} contains ${groupId}, so it cannot be its member`);
    }
    if (!group.members.some((existing) => existing.kind === member.kind && existing.id === member.id)) {
      group.members.push({ kind: member.kind, id: member.id });
    }
  }

  removeMember(groupId: string, member: Subject): boolean {
    return this.dropMember(this.group(groupId), member);
  }

  private dropMember(group: Group, member: Subject): boolean {
    const index = group.members.findIndex((existing) => existing.kind === member.kind && existing.id === member.id);
    if (index === -1) {
      return false;
    }
    group.members.splice(index, 1);
    return true;
  }

  /** Removes a group, and takes it out of every group that held it. */
  removeGroup(id: string): void {
    this.group(id);
    this.groupMap.delete(id);
    for (const group of this.groupMap.values()) {
      this.dropMember(group, { kind: 'group', id });
    }
  }

  /** Whether group `outer` holds group `inner`, at any depth. */
  private contains(outer: string, inner: string): boolean {
    const stack = [outer];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const id = stack.pop() as string;
      if (seen.has(id)) {
        continue;
      }
      seen.add(id);
      for (const member of this.groupMap.get(id)?.members ?? []) {
        if (member.kind === 'group') {
          if (member.id === inner) {
            return true;
          }
          stack.push(member.id);
        }
      }
    }
    return false;
  }

  /** The groups a user belongs to, directly or through other groups, sorted. */
  groupsOf(userId: string): string[] {
    const out = new Set<string>();
    let frontier: Subject[] = [{ kind: 'user', id: userId }];
    while (frontier.length > 0) {
      const next: Subject[] = [];
      for (const group of this.groupMap.values()) {
        if (out.has(group.id)) {
          continue;
        }
        if (group.members.some((member) => frontier.some((subject) => subject.kind === member.kind && subject.id === member.id))) {
          out.add(group.id);
          next.push({ kind: 'group', id: group.id });
        }
      }
      frontier = next;
    }
    return [...out].sort();
  }

  /** The user and every group they belong to: the subjects a binding may name to reach them. */
  subjectsOf(userId: string): Subject[] {
    return [{ kind: 'user', id: userId }, ...this.groupsOf(userId).map((id): Subject => ({ kind: 'group', id }))];
  }

  /** The users in a group, directly or through other groups, sorted. */
  membersOf(groupId: string): string[] {
    const out = new Set<string>();
    const stack = [groupId];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const id = stack.pop() as string;
      if (seen.has(id)) {
        continue;
      }
      seen.add(id);
      for (const member of this.group(id).members) {
        if (member.kind === 'user') {
          out.add(member.id);
        } else {
          stack.push(member.id);
        }
      }
    }
    return [...out].sort();
  }
}
