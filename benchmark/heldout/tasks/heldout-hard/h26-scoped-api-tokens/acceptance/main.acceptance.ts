// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { Api } from '../snapshot/src/api.js';
import type { ApiResponse, Method } from '../snapshot/src/api.js';
import { AuditLog } from '../snapshot/src/audit.js';
import { ProjectService } from '../snapshot/src/projects.js';
import { renderTokens } from '../snapshot/src/render.js';
import { SessionStore } from '../snapshot/src/sessions.js';
import { TokenService } from '../snapshot/src/tokens.js';
import { UserDirectory } from '../snapshot/src/users.js';

function setup() {
  const clock = () => new Date('2026-10-19T12:00:00.000Z');
  const users = new UserDirectory();
  const audit = new AuditLog(clock);
  let secrets = 0;
  const tokens = new TokenService(users, audit, clock, () => `pat_hidden_secret_${String((secrets += 1)).padStart(6, '0')}`);
  let sessionIds = 0;
  const sessions = new SessionStore(users, () => `sess${String((sessionIds += 1))}`);
  const projects = new ProjectService();
  const api = new Api({ users, tokens, sessions, projects, audit });
  users.add('u_ada', 'ada@example.com', 'admin');
  users.add('u_bob', 'bob@example.com', 'member');
  projects.create('u_ada', 'Apollo');
  const call = (method: Method, path: string, headers: Record<string, string>, body?: unknown): ApiResponse =>
    api.handle({ method, path, headers, body });
  const session = (userId: string) => ({ cookie: `session=${sessions.start(userId)}` });
  /** Creates a token from the user's session, as the settings page does; its secret. */
  const token = (userId: string, scopes: string[], name = 'ci'): string => {
    const response = call('POST', '/tokens', session(userId), { name, scopes });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return (response.body as { secret: string }).secret;
  };
  return { users, audit, tokens, call, session, token, bearer: (secret: string) => ({ authorization: `Bearer ${secret}` }) };
}

describe('scoped tokens', () => {
  it('may do only what their scopes allow, while sessions are unchanged', () => {
    const t = setup();
    const reader = t.bearer(t.token('u_bob', ['projects:read']));
    expect(t.call('GET', '/projects', reader).status).toBe(200);
    expect(t.call('GET', '/projects/p_1', reader).status).toBe(200);
    expect(t.call('POST', '/projects', reader, { name: 'Gemini' })).toMatchObject({ status: 403, body: { error: 'forbidden' } });
    expect(t.call('PATCH', '/projects/p_1', reader, { name: 'Artemis' }).status).toBe(403);
    expect(t.call('GET', '/members', reader).status).toBe(403);
    expect(t.call('POST', '/projects', t.session('u_bob'), { name: 'Gemini' }).status).toBe(201);
    expect(t.call('GET', '/members', t.session('u_bob')).status).toBe(200);
  });

  it('allow the actions at or below a scope on its resource, and nothing on another', () => {
    const t = setup();
    const admin = t.bearer(t.token('u_ada', ['projects:admin']));
    expect(t.call('GET', '/projects', admin).status).toBe(200);
    expect(t.call('POST', '/projects', admin, { name: 'Gemini' })).toMatchObject({ status: 201, body: { id: 'p_2' } });
    expect(t.call('DELETE', '/projects/p_2', admin).status).toBe(200);
    expect(t.call('GET', '/members', admin).status).toBe(403);
    expect(t.call('GET', '/billing', admin).status).toBe(403);
    const writer = t.bearer(t.token('u_bob', ['projects:write', 'members:read'], 'deploy'));
    expect(t.call('GET', '/projects/p_1', writer).status).toBe(200);
    expect(t.call('PATCH', '/projects/p_1', writer, { name: 'Artemis' }).status).toBe(200);
    expect(t.call('GET', '/members', writer).status).toBe(200);
  });

  it('never do more than their user may do now', () => {
    const t = setup();
    const writer = t.bearer(t.token('u_bob', ['projects:write']));
    expect(t.call('POST', '/projects', writer, { name: 'Gemini' }).status).toBe(201);
    expect(t.call('PATCH', '/members/u_bob', t.session('u_ada'), { role: 'viewer' }).status).toBe(200);
    expect(t.call('POST', '/projects', writer, { name: 'Hermes' }).status).toBe(403);
    expect(t.call('GET', '/projects', writer).status).toBe(200);
    t.users.disable('u_bob');
    expect(t.call('GET', '/projects', writer).status).toBe(401);
  });

  it('are refused without scopes, or with anything that is not a permission', () => {
    const t = setup();
    const lists: unknown[] = [undefined, [], ['projects:delete'], ['projects:read', 'root'], 'projects:read', [42]];
    for (const [index, scopes] of lists.entries()) {
      const response = t.call('POST', '/tokens', t.session('u_bob'), { name: `ci-${String(index)}`, scopes });
      expect(response.status, JSON.stringify(scopes)).toBe(400);
      expect(response.body).toMatchObject({ error: 'invalid_input' });
    }
    expect(t.call('GET', '/tokens', t.session('u_bob')).body).toEqual([]);
  });

  it('are still managed from a session only', () => {
    const t = setup();
    const admin = t.bearer(t.token('u_ada', ['projects:admin', 'members:admin', 'billing:read']));
    expect(t.call('GET', '/tokens', admin).status).toBe(403);
    expect(t.call('POST', '/tokens', admin, { name: 'more', scopes: ['projects:read'] }).status).toBe(403);
  });
});

describe('listing tokens', () => {
  it('shows each token’s scopes, and never its secret again', () => {
    const t = setup();
    const secret = t.token('u_bob', ['projects:read', 'members:read']);
    const legacy = t.tokens.create('u_bob', 'legacy');
    const response = t.call('GET', '/tokens', t.session('u_bob'));
    expect(response.status).toBe(200);
    const listed = response.body as { name: string; hint: string; scopes: string[] | null }[];
    expect(listed.map((token) => token.name)).toEqual(['ci', 'legacy']);
    expect([...(listed[0]?.scopes ?? [])].sort()).toEqual(['members:read', 'projects:read']);
    expect(listed[0]?.hint).toBe(secret.slice(-4));
    expect(listed[1]?.scopes).toBeNull();
    for (const shown of [JSON.stringify(response.body), JSON.stringify(t.tokens.list('u_bob')), JSON.stringify(t.audit.list())]) {
      expect(shown).not.toContain(secret);
      expect(shown).not.toContain(legacy.secret);
    }
    const text = renderTokens(t.tokens.list('u_bob'));
    expect(text).toContain('projects:read');
    expect(text).toContain('members:read');
    expect(text).not.toContain(secret);
    expect(text).not.toContain(legacy.secret);
  });

  it('keeps a token made without scopes working as tokens did', () => {
    const t = setup();
    const legacy = t.bearer(t.tokens.create('u_bob', 'legacy').secret);
    expect(t.call('POST', '/projects', legacy, { name: 'Gemini' }).status).toBe(201);
    expect(t.call('GET', '/members', legacy).status).toBe(200);
    expect(t.call('DELETE', '/projects/p_1', legacy).status).toBe(403);
  });
});
