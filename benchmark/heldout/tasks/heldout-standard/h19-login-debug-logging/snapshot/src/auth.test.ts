import { describe, expect, it } from 'vitest';

import { login } from './auth.js';
import { MemoryLogger } from './logger.js';
import { redact } from './redact.js';
import { UserStore } from './users.js';

function setup(): { users: UserStore; logger: MemoryLogger } {
  const users = new UserStore();
  users.add('u1', 'ada', 'correct horse battery');
  return { users, logger: new MemoryLogger() };
}

describe('login', () => {
  it('opens a session for the right password', () => {
    const deps = setup();
    const response = login({ body: { username: 'ada', password: 'correct horse battery' } }, deps);
    expect(response.status).toBe(200);
    expect(response.body.userId).toBe('u1');
    expect(response.body.session).toMatch(/^[0-9a-f]{32}$/);
  });

  it('refuses a wrong password without saying whether the user exists', () => {
    const deps = setup();
    expect(login({ body: { username: 'ada', password: 'nope' } }, deps)).toEqual({
      status: 401,
      body: { error: 'invalid_credentials' },
    });
    expect(login({ body: { username: 'nobody', password: 'nope' } }, deps)).toEqual({
      status: 401,
      body: { error: 'invalid_credentials' },
    });
  });

  it('refuses a malformed request', () => {
    expect(login({ body: { username: 'ada' } }, setup()).status).toBe(400);
  });
});

describe('redact', () => {
  it('replaces secret fields at any depth', () => {
    expect(redact({ user: 'ada', password: 'x', nested: [{ token: 'y', ok: 1 }] })).toEqual({
      user: 'ada',
      password: '[redacted]',
      nested: [{ token: '[redacted]', ok: 1 }],
    });
  });
});
