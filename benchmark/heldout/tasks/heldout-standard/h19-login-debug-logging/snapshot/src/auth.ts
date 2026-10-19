import { randomBytes } from 'node:crypto';

import type { Logger } from './logger.js';
import type { UserStore } from './users.js';

export interface LoginRequest {
  body: { username?: unknown; password?: unknown; remember?: unknown };
}

export interface LoginResponse {
  status: number;
  body: { session?: string; userId?: string; error?: string };
}

export function login(request: LoginRequest, deps: { users: UserStore; logger: Logger }): LoginResponse {
  const { username, password } = request.body;
  if (typeof username !== 'string' || typeof password !== 'string') {
    return { status: 400, body: { error: 'invalid_request' } };
  }
  const user = deps.users.check(username, password);
  if (user === null) {
    deps.logger.info('login failed', { username });
    return { status: 401, body: { error: 'invalid_credentials' } };
  }
  const session = randomBytes(16).toString('hex');
  deps.logger.info('login succeeded', { userId: user.id });
  return { status: 200, body: { session, userId: user.id } };
}
