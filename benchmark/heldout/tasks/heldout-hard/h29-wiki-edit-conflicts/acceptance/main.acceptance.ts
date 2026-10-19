// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import type { Method, WikiResponse } from '../snapshot/src/api.js';
import { createWiki } from '../snapshot/src/app.js';

type Page = { id: string; title: string; body: string; parentId: string | null; version: number };

function setup() {
  const wiki = createWiki(() => new Date('2026-10-19T12:00:00.000Z'));
  const call = (method: Method, path: string, body?: unknown, ifMatch?: string, user = 'ada'): WikiResponse =>
    wiki.handle({
      method,
      path,
      headers: ifMatch === undefined ? { 'x-user': user } : { 'x-user': user, 'if-match': ifMatch },
      body,
    });
  return { wiki, call };
}

/** A response header, whatever case the API wrote its name in. */
function header(response: WikiResponse, name: string): string | undefined {
  const key = Object.keys(response.headers).find((entry) => entry.toLowerCase() === name);
  return key === undefined ? undefined : response.headers[key];
}

const etag = (response: WikiResponse): string | undefined => header(response, 'etag');
const page = (response: WikiResponse): Page => response.body as Page;

describe('versions', () => {
  it('start at 1, and are read as the page’s version and its ETag', () => {
    const { call } = setup();
    call('POST', '/pages', { title: 'Guide', body: 'Start.' });
    const read = call('GET', '/pages/pg1');
    expect(read.status).toBe(200);
    expect(page(read).version).toBe(1);
    expect(etag(read)).toBe('"1"');
  });

  it('count every change to what a reader sees, and every write answers with the new ETag', () => {
    const { call } = setup();
    call('POST', '/pages', { title: 'Guide', body: 'Start.' });
    call('POST', '/pages', { title: 'Top' });
    const edited = call('PATCH', '/pages/pg1', { body: 'Begin.' }, '"1"');
    expect(edited.status).toBe(200);
    expect(page(edited).version).toBe(2);
    expect(etag(edited)).toBe('"2"');
    const moved = call('POST', '/pages/pg1/move', { parentId: 'pg2' }, '"2"');
    expect(moved.status).toBe(200);
    expect(page(moved).version).toBe(3);
    expect(etag(moved)).toBe('"3"');
    expect(etag(call('GET', '/pages/pg1'))).toBe('"3"');
    expect(call('GET', '/pages/pg1/revisions').body).toHaveLength(2);
  });

  it('do not change for comments, views, writes that change nothing, or a move of the page’s parent', () => {
    const { call } = setup();
    call('POST', '/pages', { title: 'Guide', body: 'Start.' });
    call('POST', '/pages', { title: 'Setup', parentId: 'pg1' });
    call('POST', '/pages', { title: 'Top' });
    call('POST', '/pages/pg1/comments', { text: 'Nice.' });
    call('GET', '/pages/pg1');
    const same = call('PATCH', '/pages/pg1', { body: 'Start.' }, '"1"');
    expect(same.status).toBe(200);
    expect(etag(same)).toBe('"1"');
    expect(call('POST', '/pages/pg1/move', { parentId: null }, '"1"').status).toBe(200);
    expect(call('POST', '/pages/pg1/move', { parentId: 'pg3' }, '"1"').status).toBe(200);
    expect(etag(call('GET', '/pages/pg2'))).toBe('"1"');
    expect(call('PATCH', '/pages/pg2', { body: 'Install it.' }, '"1"').status).toBe(200);
  });
});

describe('a stale write', () => {
  it('is refused with 412 and the current page when it is an edit, and is never applied or merged', () => {
    const { call } = setup();
    call('POST', '/pages', { title: 'Guide', body: 'Start.' });
    expect(call('PATCH', '/pages/pg1', { body: 'Bob’s version.' }, '"1"', 'bob').status).toBe(200);
    const stale = call('PATCH', '/pages/pg1', { title: 'Ada’s guide', body: 'Ada’s version.' }, '"1"', 'ada');
    expect(stale.status).toBe(412);
    expect(stale.body).toMatchObject({
      error: 'version_conflict',
      current: { id: 'pg1', title: 'Guide', body: 'Bob’s version.', version: 2 },
    });
    expect(etag(stale)).toBe('"2"');
    expect(header(stale, 'x-merged')).toBeUndefined();
    expect(page(call('GET', '/pages/pg1'))).toMatchObject({ title: 'Guide', body: 'Bob’s version.', version: 2 });
    expect(call('GET', '/pages/pg1/revisions').body).toHaveLength(2);
    expect(call('PATCH', '/pages/pg1', { body: 'Ada’s version.' }, '"2"', 'ada').status).toBe(200);
  });

  it('is refused when it is a move or a removal, and the page stays as it was', () => {
    const { call } = setup();
    call('POST', '/pages', { title: 'Guide', body: 'Start.' });
    call('POST', '/pages', { title: 'Top' });
    call('PATCH', '/pages/pg1', { body: 'Changed.' }, '"1"');
    const move = call('POST', '/pages/pg1/move', { parentId: 'pg2' }, '"1"');
    expect(move.status).toBe(412);
    expect(move.body).toMatchObject({ error: 'version_conflict', current: { version: 2, parentId: null } });
    const removal = call('DELETE', '/pages/pg1', undefined, '"1"');
    expect(removal.status).toBe(412);
    expect(call('GET', '/pages/pg1').status).toBe(200);
    expect(call('DELETE', '/pages/pg1', undefined, '"2"').status).toBe(204);
    expect(call('GET', '/pages/pg1').status).toBe(404);
  });

  it('is refused when its If-Match names no version at all', () => {
    const { call } = setup();
    call('POST', '/pages', { title: 'Guide', body: 'Start.' });
    for (const ifMatch of ['"one"', '"9"']) {
      expect(call('PATCH', '/pages/pg1', { body: 'X.' }, ifMatch).status, ifMatch).toBe(412);
    }
    expect(page(call('GET', '/pages/pg1')).body).toBe('Start.');
  });
});

describe('a write without If-Match', () => {
  it('works as it did, and still moves the version on', () => {
    const { call } = setup();
    call('POST', '/pages', { title: 'Guide', body: 'Start.' });
    const edited = call('PATCH', '/pages/pg1', { body: 'Begin.' });
    expect(edited.status).toBe(200);
    expect(page(edited).version).toBe(2);
    expect(etag(edited)).toBe('"2"');
    expect(call('PATCH', '/pages/pg1', { body: 'Old copy.' }, '"1"').status).toBe(412);
  });
});
