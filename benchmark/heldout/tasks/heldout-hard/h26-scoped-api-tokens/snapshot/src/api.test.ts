import { describe, expect, it } from 'vitest';

import { Api } from './api.js';
import type { Method } from './api.js';
import { AuditLog } from './audit.js';
import { ApiError } from './errors.js';
import { allows, roleAllows } from './permissions.js';
import { ProjectService } from './projects.js';
import { renderAudit, renderTokens } from './render.js';
import { hashSecret, sameHash } from './secrets.js';
import { SessionStore } from './sessions.js';
import { TokenService } from './tokens.js';
import { UserDirectory } from './users.js';

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof ApiError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected an ApiError');
}

/** The API with three users, one project, secrets and session ids that are predictable. */
function setup() {
  const clock = () => new Date('2026-10-19T12:00:00.000Z');
  const users = new UserDirectory();
  const audit = new AuditLog(clock);
  let secrets = 0;
  const tokens = new TokenService(users, audit, clock, () => `pat_test_secret_${String((secrets += 1)).padStart(6, '0')}`);
  let sessionIds = 0;
  const sessions = new SessionStore(users, () => `sess${String((sessionIds += 1))}`);
  const projects = new ProjectService();
  const api = new Api({ users, tokens, sessions, projects, audit });
  users.add('u_ada', 'ada@example.com', 'admin');
  users.add('u_bob', 'bob@example.com', 'member');
  users.add('u_cy', 'cy@example.com', 'viewer');
  projects.create('u_ada', 'Apollo');
  return {
    users,
    audit,
    tokens,
    call: (method: Method, path: string, headers: Record<string, string>, body?: unknown) =>
      api.handle({ method, path, headers, body }),
    session: (userId: string) => ({ cookie: `theme=dark; session=${sessions.start(userId)}` }),
    bearer: (secret: string) => ({ authorization: `Bearer ${secret}` }),
  };
}

describe('permissions', () => {
  it('allow the actions below them on the same resource, and nothing on another', () => {
    expect(allows('projects:admin', 'projects:read')).toBe(true);
    expect(allows('projects:write', 'projects:read')).toBe(true);
    expect(allows('projects:read', 'projects:write')).toBe(false);
    expect(allows('projects:admin', 'members:read')).toBe(false);
    expect(roleAllows('member', 'projects:read')).toBe(true);
    expect(roleAllows('member', 'projects:admin')).toBe(false);
    expect(roleAllows('viewer', 'billing:read')).toBe(false);
    expect(roleAllows('admin', 'billing:read')).toBe(true);
  });
});

describe('users and secrets', () => {
  it('keeps users with one role each, and refuses what it cannot keep', () => {
    const { users } = setup();
    expect(users.get('u_bob')).toEqual({ id: 'u_bob', email: 'bob@example.com', role: 'member', disabled: false });
    expect(code(() => users.add('u_bob', 'robert@example.com', 'member'))).toBe('duplicate');
    expect(code(() => users.add('u_dee', 'BOB@example.com', 'member'))).toBe('duplicate');
    expect(code(() => users.add('dee', 'dee@example.com', 'member'))).toBe('invalid_input');
    expect(code(() => users.add('u_dee', 'not-an-email', 'member'))).toBe('invalid_input');
    expect(users.setRole('u_bob', 'viewer').role).toBe('viewer');
    expect(code(() => users.get('u_zed'))).toBe('not_found');
  });

  it('stores the hash of a secret, compared in constant time', () => {
    const hash = hashSecret('pat_abc');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(sameHash(hash, hashSecret('pat_abc'))).toBe(true);
    expect(sameHash(hash, hashSecret('pat_abd'))).toBe(false);
    expect(sameHash(hash, 'abc')).toBe(false);
  });
});

describe('tokens', () => {
  it('show a secret once, and keep only its hash and last four characters', () => {
    const { tokens } = setup();
    const created = tokens.create('u_bob', ' ci ');
    expect(created.secret).toBe('pat_test_secret_000001');
    expect(created.token).toMatchObject({ id: 'tok_1', name: 'ci', hint: '0001', lastUsedAt: null, revoked: false });
    expect(JSON.stringify(tokens.list('u_bob'))).not.toContain(created.secret);
    expect(code(() => tokens.create('u_bob', 'ci'))).toBe('duplicate');
    expect(code(() => tokens.create('u_bob', ' '))).toBe('invalid_input');
  });

  it('authenticate as their user, until revoked or the user is disabled', () => {
    const { users, tokens } = setup();
    const { secret, token } = tokens.create('u_bob', 'ci');
    expect(tokens.authenticate(secret)).toMatchObject({ user: { id: 'u_bob' }, tokenId: token.id });
    expect(tokens.list('u_bob')[0]?.lastUsedAt).toBe('2026-10-19T12:00:00.000Z');
    expect(code(() => tokens.authenticate('pat_wrong'))).toBe('unauthenticated');
    users.disable('u_bob');
    expect(code(() => tokens.authenticate(secret))).toBe('unauthenticated');
  });

  it('are revoked only by their owner, and the audit log never holds a secret', () => {
    const { tokens, audit } = setup();
    const { secret, token } = tokens.create('u_bob', 'ci');
    expect(code(() => tokens.revoke('u_ada', token.id))).toBe('not_found');
    expect(tokens.revoke('u_bob', token.id).revoked).toBe(true);
    expect(code(() => tokens.authenticate(secret))).toBe('unauthenticated');
    expect(audit.list().map((entry) => entry.action)).toEqual(['token.created', 'token.revoked']);
    expect(JSON.stringify(audit.list())).not.toContain(secret);
  });
});

describe('the API', () => {
  it('authenticates a request by token or by session, and refuses one with neither', () => {
    const t = setup();
    const { secret } = t.tokens.create('u_cy', 'reader');
    expect(t.call('GET', '/projects', t.bearer(secret))).toMatchObject({ status: 200, body: [{ id: 'p_1', name: 'Apollo' }] });
    expect(t.call('GET', '/projects', t.session('u_cy')).status).toBe(200);
    expect(t.call('GET', '/projects', {})).toMatchObject({ status: 401, body: { error: 'unauthenticated' } });
    expect(t.call('GET', '/projects', { authorization: 'Basic eDp5' }).status).toBe(401);
    expect(t.call('GET', '/projects', t.bearer('pat_nope')).status).toBe(401);
  });

  it('authorizes every route by the user’s role at the time of the request', () => {
    const t = setup();
    const { secret } = t.tokens.create('u_bob', 'ci');
    expect(t.call('POST', '/projects', t.bearer(secret), { name: 'Gemini' })).toMatchObject({
      status: 201,
      body: { id: 'p_2', ownerId: 'u_bob' },
    });
    expect(t.call('DELETE', '/projects/p_2', t.bearer(secret))).toMatchObject({ status: 403, body: { error: 'forbidden' } });
    expect(t.call('GET', '/billing', t.bearer(secret)).status).toBe(403);
    expect(t.call('PATCH', '/members/u_bob', t.session('u_ada'), { role: 'viewer' }).status).toBe(200);
    expect(t.call('PATCH', '/projects/p_2', t.bearer(secret), { name: 'Hermes' }).status).toBe(403);
    expect(t.call('GET', '/projects/p_2', t.bearer(secret)).status).toBe(200);
  });

  it('renames, archives and reports, for those allowed to', () => {
    const t = setup();
    const admin = t.session('u_ada');
    expect(t.call('PATCH', '/projects/p_1', admin, { name: 'Artemis' })).toMatchObject({ status: 200, body: { name: 'Artemis' } });
    expect(t.call('PATCH', '/projects/p_1', admin, {}).status).toBe(400);
    expect(t.call('DELETE', '/projects/p_1', admin)).toMatchObject({ status: 200, body: { archived: true } });
    expect(t.call('GET', '/projects', admin).body).toEqual([]);
    expect(t.call('GET', '/billing', admin)).toMatchObject({ status: 200, body: { seats: 3 } });
    expect(t.call('GET', '/projects/p_9', admin).status).toBe(404);
    expect(t.call('GET', '/nowhere', admin).status).toBe(404);
    expect(t.call('POST', '/billing', admin).status).toBe(405);
    expect(t.call('PATCH', '/members/u_bob', admin, { role: 'owner' }).status).toBe(400);
  });

  it('manages tokens from a session only', () => {
    const t = setup();
    const { secret, token } = t.tokens.create('u_ada', 'automation');
    expect(t.call('GET', '/tokens', t.bearer(secret)).status).toBe(403);
    expect(t.call('DELETE', `/tokens/${token.id}`, t.bearer(secret)).status).toBe(403);
    expect(t.call('POST', '/tokens', t.bearer(secret), { name: 'more' }).status).toBe(403);
    const listed = t.call('GET', '/tokens', t.session('u_ada'));
    expect(listed).toMatchObject({ status: 200, body: [{ id: token.id, name: 'automation', hint: secret.slice(-4) }] });
    expect(JSON.stringify(listed.body)).not.toContain(secret);
    expect(t.call('DELETE', `/tokens/${token.id}`, t.session('u_ada'))).toMatchObject({ status: 200, body: { revoked: true } });
    expect(t.call('GET', '/projects', t.bearer(secret)).status).toBe(401);
  });
});

describe('rendering', () => {
  it('shows tokens and the audit log as text, never a secret', () => {
    const t = setup();
    const { secret, token } = t.tokens.create('u_bob', 'ci');
    t.tokens.authenticate(secret);
    t.tokens.create('u_bob', 'backup');
    t.tokens.revoke('u_bob', token.id);
    const text = renderTokens(t.tokens.list('u_bob'));
    expect(text.split('\n')).toHaveLength(2);
    expect(text).toContain('…0001');
    expect(text).toContain('revoked');
    expect(text).toContain('never used');
    expect(text).not.toContain(secret);
    expect(renderTokens([])).toBe('No tokens yet.');
    expect(renderAudit(t.audit.list()).split('\n')).toHaveLength(3);
  });
});
