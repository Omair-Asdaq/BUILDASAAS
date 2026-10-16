// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { createApi } from '../snapshot/src/api.js';
import type { Doc } from '../snapshot/src/api.js';

const store = (): Map<string, Doc> => new Map([['d1', { id: 'd1', version: 3, body: 'draft' }]]);
const put = (ifMatch: string | null, body: string) => ({
  method: 'PUT' as const,
  path: '/documents/d1',
  headers: ifMatch === null ? {} : { 'if-match': ifMatch },
  body: { body },
});

describe('optimistic concurrency, HTTP surface', () => {
  it('requires if-match on a write', () => {
    const docs = store();
    expect(createApi(docs)(put(null, 'x')).status).toBe(428);
    expect(docs.get('d1')).toEqual({ id: 'd1', version: 3, body: 'draft' });
  });

  it('refuses a stale if-match with 412 and the current version', () => {
    const docs = store();
    const response = createApi(docs)(put('"2"', 'stale'));
    expect(response.status).toBe(412);
    expect(response.body).toEqual({ currentVersion: 3 });
    expect(docs.get('d1')?.body).toBe('draft');
  });

  it('applies a write against the current etag and returns the new one', () => {
    const docs = store();
    const handle = createApi(docs);
    const response = handle(put('"3"', 'final'));
    expect(response).toEqual({
      status: 200,
      headers: { etag: '"4"' },
      body: { id: 'd1', version: 4, body: 'final' },
    });
    expect(handle(put('"3"', 'late')).status).toBe(412);
    expect(handle({ method: 'GET', path: '/documents/d1', headers: {} }).headers.etag).toBe('"4"');
  });

  it('answers 404 for an unknown document', () => {
    const handle = createApi(store());
    expect(handle({ method: 'GET', path: '/documents/nope', headers: {} }).status).toBe(404);
    expect(handle({ ...put('"1"', 'x'), path: '/documents/nope' }).status).toBe(404);
  });
});
