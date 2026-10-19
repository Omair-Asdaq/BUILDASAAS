import { ApiError } from './errors.js';
import { isRole } from './permissions.js';
import type { Role } from './permissions.js';

export interface User {
  id: string;
  email: string;
  role: Role;
  disabled: boolean;
}

const USER_ID = /^u_[a-z0-9]{2,20}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The workspace's users and their roles. */
export class UserDirectory {
  private readonly users = new Map<string, User>();

  add(id: string, email: string, role: Role): User {
    if (!USER_ID.test(id)) {
      throw new ApiError('invalid_input', `not a user id: ${id}`);
    }
    const address = email.trim().toLowerCase();
    if (!EMAIL.test(address)) {
      throw new ApiError('invalid_input', `not an email address: ${email}`);
    }
    if (!isRole(role)) {
      throw new ApiError('invalid_input', `not a role: ${String(role)}`);
    }
    if (this.users.has(id) || [...this.users.values()].some((user) => user.email === address)) {
      throw new ApiError('duplicate', `${id} or ${address} is already a user`);
    }
    const user: User = { id, email: address, role, disabled: false };
    this.users.set(id, user);
    return { ...user };
  }

  get(id: string): User {
    return { ...this.require(id) };
  }

  setRole(id: string, role: Role): User {
    if (!isRole(role)) {
      throw new ApiError('invalid_input', `not a role: ${String(role)}`);
    }
    const user = this.require(id);
    user.role = role;
    return { ...user };
  }

  /** Disables a user: they can no longer sign in, and nothing they hold works. */
  disable(id: string): User {
    const user = this.require(id);
    user.disabled = true;
    return { ...user };
  }

  /** Every user, by id. */
  list(): User[] {
    return [...this.users.values()].sort((a, b) => (a.id < b.id ? -1 : 1)).map((user) => ({ ...user }));
  }

  private require(id: string): User {
    const user = this.users.get(id);
    if (user === undefined) {
      throw new ApiError('not_found', `no user ${id}`);
    }
    return user;
  }
}
