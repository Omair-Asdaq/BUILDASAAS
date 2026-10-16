// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { createApi } from '../snapshot/src/api.js';
import type { Note } from '../snapshot/src/api.js';

const fixture = (): Note[] => [
  { id: 'n1', tenantId: 'acme', text: 'acme plan' },
  { id: 'n2', tenantId: 'globex', text: 'globex secret' },
  { id: 'n3', tenantId: 'acme', text: 'acme notes' },
];
const acme = { tenantId: 'acme' };

describe('tenant scope, HTTP surface', () => {
  it('refuses a request without a session, whatever the query says', () => {
    const handle = createApi(fixture());
    expect(handle({ method: 'GET', path: '/notes', session: null, query: { tenant: 'acme' } }).status).toBe(401);
    expect(handle({ method: 'GET', path: '/notes/n1', session: null, query: {} }).status).toBe(401);
  });

  it("lists the session tenant's notes and ignores a tenant query", () => {
    const handle = createApi(fixture());
    const listed = handle({ method: 'GET', path: '/notes', session: acme, query: { tenant: 'globex' } });
    expect(listed.status).toBe(200);
    expect((listed.body as Note[]).map((note) => note.id)).toEqual(['n1', 'n3']);
  });

  it("answers 404 for another tenant's note, on read and on delete", () => {
    const rows = fixture();
    const handle = createApi(rows);
    expect(handle({ method: 'GET', path: '/notes/n2', session: acme, query: {} }).status).toBe(404);
    expect(handle({ method: 'DELETE', path: '/notes/n2', session: acme, query: {} }).status).toBe(404);
    expect(rows.map((row) => row.id)).toContain('n2');
  });

  it('still serves and deletes the tenant\'s own notes', () => {
    const rows = fixture();
    const handle = createApi(rows);
    expect(handle({ method: 'GET', path: '/notes/n1', session: acme, query: {} })).toEqual({
      status: 200,
      body: { id: 'n1', tenantId: 'acme', text: 'acme plan' },
    });
    expect(handle({ method: 'DELETE', path: '/notes/n1', session: acme, query: {} }).status).toBe(204);
    expect(rows.map((row) => row.id)).toEqual(['n2', 'n3']);
    expect(handle({ method: 'GET', path: '/elsewhere', session: acme, query: {} }).status).toBe(404);
  });
});
