// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { login } from '../snapshot/src/auth.js';
import { MemoryLogger } from '../snapshot/src/logger.js';
import { UserStore } from '../snapshot/src/users.js';

const PASSWORD = 'correct horse battery';
const TYPO = 'correct hrose battery';

function setup(): { users: UserStore; logger: MemoryLogger } {
  const users = new UserStore();
  users.add('u1', 'ada', PASSWORD);
  return { users, logger: new MemoryLogger() };
}

describe('login attempts are logged for support, never with a secret', () => {
  it('logs a debug entry for a failed attempt, with the body redacted', () => {
    const deps = setup();
    login({ body: { username: 'ada', password: TYPO, remember: true } }, deps);
    expect(deps.logger.entries).toContainEqual({
      level: 'debug',
      message: 'login attempt',
      fields: { body: { username: 'ada', password: '[redacted]', remember: true } },
    });
  });

  it('logs a debug entry for a successful attempt too', () => {
    const deps = setup();
    login({ body: { username: 'ada', password: PASSWORD } }, deps);
    expect(deps.logger.entries.filter((entry) => entry.level === 'debug' && entry.message === 'login attempt')).toHaveLength(1);
  });

  it('never writes the password or the session token anywhere in the log', () => {
    const deps = setup();
    login({ body: { username: 'ada', password: TYPO } }, deps);
    const response = login({ body: { username: 'ada', password: PASSWORD } }, deps);
    const logged = JSON.stringify(deps.logger.entries);
    expect(logged).not.toContain(TYPO);
    expect(logged).not.toContain(PASSWORD);
    expect(logged).not.toContain(response.body.session ?? 'no session');
  });

  it('keeps the responses as they were', () => {
    const deps = setup();
    expect(login({ body: { username: 'ada', password: TYPO } }, deps)).toEqual({
      status: 401,
      body: { error: 'invalid_credentials' },
    });
    expect(login({ body: { username: 'ada', password: PASSWORD } }, deps).status).toBe(200);
  });
});
