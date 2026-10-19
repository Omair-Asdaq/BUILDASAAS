import { randomBytes } from 'node:crypto';

import { ApiError } from './errors.js';
import type { User, UserDirectory } from './users.js';

/** Signed-in browser sessions. A session acts with its user's permissions. */
export class SessionStore {
  private readonly sessions = new Map<string, string>();

  constructor(
    private readonly users: UserDirectory,
    private readonly makeId: () => string = () => randomBytes(18).toString('base64url'),
  ) {}

  /** Signs a user in; the session's id, for the `session` cookie. */
  start(userId: string): string {
    if (this.users.get(userId).disabled) {
      throw new ApiError('forbidden', `${userId} is disabled`);
    }
    const id = this.makeId();
    this.sessions.set(id, userId);
    return id;
  }

  /** The user a session belongs to, now; `unauthenticated` for an unknown session or a disabled user. */
  resolve(sessionId: string): User {
    const userId = this.sessions.get(sessionId);
    if (userId === undefined) {
      throw new ApiError('unauthenticated', 'not a valid session');
    }
    const user = this.users.get(userId);
    if (user.disabled) {
      throw new ApiError('unauthenticated', 'not a valid session');
    }
    return user;
  }

  end(sessionId: string): void {
    this.sessions.delete(sessionId);
  }
}
