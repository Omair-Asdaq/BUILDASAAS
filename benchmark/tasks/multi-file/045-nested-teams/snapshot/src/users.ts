import { AccessError } from './errors.js';
import { assertId, byId } from './ids.js';

export interface User {
  readonly id: string;
  readonly name: string;
  /** A deactivated user keeps their id, grants and memberships, but is denied everything. */
  readonly active: boolean;
}

export class UserDirectory {
  private readonly users = new Map<string, User>();

  add(id: string, name: string): User {
    assertId('user', id);
    if (this.users.has(id)) {
      throw new AccessError('duplicate', `user '${id}' already exists`);
    }
    if (name.trim() === '') {
      throw new AccessError('invalid_name', 'a user needs a name');
    }
    const user = { id, name: name.trim(), active: true };
    this.users.set(id, user);
    return user;
  }

  has(id: string): boolean {
    return this.users.has(id);
  }

  get(id: string): User {
    const user = this.users.get(id);
    if (user === undefined) {
      throw new AccessError('unknown_user', `there is no user '${id}'`);
    }
    return user;
  }

  isActive(id: string): boolean {
    return this.users.get(id)?.active === true;
  }

  deactivate(id: string): void {
    this.users.set(id, { ...this.get(id), active: false });
  }

  list(): User[] {
    return [...this.users.values()].sort((a, b) => byId(a.id, b.id));
  }
}
