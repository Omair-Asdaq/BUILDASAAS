import { describe, expect, it } from 'vitest';

import type { Method } from './api.js';
import { createWiki } from './app.js';
import { WikiError } from './errors.js';

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof WikiError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected a WikiError');
}

function setup() {
  const wiki = createWiki(() => new Date('2026-10-19T12:00:00.000Z'));
  const call = (method: Method, path: string, body?: unknown, user = 'ada') =>
    wiki.handle({ method, path, headers: { 'x-user': user }, body });
  return { wiki, call };
}

describe('pages', () => {
  it('are created under a parent, titled uniquely among their siblings', () => {
    const { wiki } = setup();
    const guide = wiki.service.create('Guide', 'Start here.', 'ada');
    const setupPage = wiki.service.create(' Setup ', 'Install it.', 'ada', guide.id);
    expect(setupPage).toMatchObject({ title: 'Setup', parentId: guide.id, updatedBy: 'ada' });
    expect(code(() => wiki.service.create('setup', '', 'bob', guide.id))).toBe('conflict');
    expect(wiki.service.create('Setup', '', 'bob').parentId).toBeNull();
    expect(code(() => wiki.service.create(' ', '', 'bob'))).toBe('invalid_input');
    expect(code(() => wiki.service.create('Orphan', '', 'bob', 'pg99'))).toBe('not_found');
  });

  it('record a revision per change to their content, and none for an edit that changes nothing', () => {
    const { wiki } = setup();
    const page = wiki.service.create('Guide', 'One.', 'ada');
    wiki.service.update(page.id, { body: 'Two.' }, 'bob');
    wiki.service.update(page.id, { body: 'Two.' }, 'bob');
    wiki.service.update(page.id, { title: 'The guide' }, 'cy');
    expect(wiki.revisions.list(page.id).map((revision) => [revision.number, revision.title, revision.body])).toEqual([
      [1, 'Guide', 'One.'],
      [2, 'Guide', 'Two.'],
      [3, 'The guide', 'Two.'],
    ]);
    expect(wiki.service.get(page.id)).toMatchObject({ title: 'The guide', body: 'Two.', updatedBy: 'cy' });
  });

  it('move with their children, and never under themselves', () => {
    const { wiki } = setup();
    const a = wiki.service.create('A', '', 'ada');
    const b = wiki.service.create('B', '', 'ada', a.id);
    const c = wiki.service.create('C', '', 'ada', b.id);
    const top = wiki.service.create('Top', '', 'ada');
    expect(wiki.service.move(b.id, top.id, 'bob')).toMatchObject({ parentId: top.id, updatedBy: 'bob' });
    expect(wiki.service.breadcrumbs(c.id).map((page) => page.title)).toEqual(['Top', 'B', 'C']);
    expect(code(() => wiki.service.move(top.id, c.id, 'bob'))).toBe('invalid_input');
    expect(code(() => wiki.service.move(b.id, b.id, 'bob'))).toBe('invalid_input');
    expect(wiki.revisions.list(b.id)).toHaveLength(1);
  });

  it('are removed only without children, with everything beside them', () => {
    const { wiki } = setup();
    const a = wiki.service.create('A', 'alpha words', 'ada');
    const b = wiki.service.create('B', '', 'ada', a.id);
    wiki.service.comment(a.id, 'bob', 'Nice.');
    expect(code(() => wiki.service.remove(a.id))).toBe('conflict');
    wiki.service.remove(b.id);
    wiki.service.remove(a.id);
    expect(code(() => wiki.service.get(a.id))).toBe('not_found');
    expect(wiki.comments.forPage(a.id)).toEqual([]);
    expect(wiki.search.query('alpha')).toEqual([]);
  });
});

describe('beside pages', () => {
  it('counts views and keeps comments, without touching the page', () => {
    const { wiki } = setup();
    const page = wiki.service.create('Guide', 'Read me.', 'ada');
    wiki.service.view(page.id);
    wiki.service.view(page.id);
    wiki.service.comment(page.id, 'bob', ' Helpful! ');
    expect(wiki.views.count(page.id)).toBe(2);
    expect(wiki.comments.forPage(page.id)).toMatchObject([{ author: 'bob', text: 'Helpful!' }]);
    expect(wiki.service.get(page.id).updatedBy).toBe('ada');
    expect(code(() => wiki.service.comment(page.id, 'bob', ' '))).toBe('invalid_input');
  });

  it('finds pages that have every word of a query', () => {
    const { wiki } = setup();
    const a = wiki.service.create('Onboarding', 'Laptops and accounts.', 'ada');
    const b = wiki.service.create('Offboarding', 'Return laptops.', 'ada');
    expect(wiki.search.query('laptops')).toEqual([a.id, b.id].sort());
    expect(wiki.search.query('return LAPTOPS')).toEqual([b.id]);
    wiki.service.update(b.id, { body: 'Hand back equipment.' }, 'ada');
    expect(wiki.search.query('laptops')).toEqual([a.id]);
    expect(wiki.search.query('')).toEqual([]);
  });

  it('renders a page with its place in the tree and its comments', () => {
    const { wiki } = setup();
    const guide = wiki.service.create('Guide', '', 'ada');
    const page = wiki.service.create('Setup', 'Install it.', 'ada', guide.id);
    wiki.service.comment(page.id, 'bob', 'Worked for me.');
    wiki.service.view(page.id);
    const text = wiki.render(page.id);
    expect(text.split('\n')[0]).toBe('Guide › Setup');
    expect(text).toContain('# Setup');
    expect(text).toContain('1 view(s)');
    expect(text).toContain('- bob: Worked for me.');
  });
});

describe('the API', () => {
  it('creates, reads, edits and removes pages', () => {
    const { call } = setup();
    const created = call('POST', '/pages', { title: 'Guide', body: 'Start.' });
    expect(created).toMatchObject({ status: 201, body: { id: 'pg1', title: 'Guide', updatedBy: 'ada' } });
    expect(call('GET', '/pages/pg1')).toMatchObject({ status: 200, body: { body: 'Start.' } });
    expect(call('PATCH', '/pages/pg1', { body: 'Begin.' }, 'bob')).toMatchObject({
      status: 200,
      body: { body: 'Begin.', updatedBy: 'bob' },
    });
    expect(call('GET', '/pages/pg1/revisions').body).toHaveLength(2);
    expect(call('DELETE', '/pages/pg1').status).toBe(204);
    expect(call('GET', '/pages/pg1')).toMatchObject({ status: 404, body: { error: 'not_found' } });
  });

  it('moves, comments, lists children and searches', () => {
    const { call } = setup();
    call('POST', '/pages', { title: 'Guide' });
    call('POST', '/pages', { title: 'Setup', body: 'Install the tools.' });
    expect(call('POST', '/pages/pg2/move', { parentId: 'pg1' })).toMatchObject({ status: 200, body: { parentId: 'pg1' } });
    expect(call('GET', '/pages/pg1/children').body).toMatchObject([{ id: 'pg2' }]);
    expect(call('POST', '/pages/pg2/comments', { text: 'Thanks' }).status).toBe(201);
    expect(call('GET', '/search?q=tools').body).toEqual(['pg2']);
    expect(call('POST', '/pages/pg2/move', { parentId: 42 }).status).toBe(400);
    expect(call('PATCH', '/pages', {}).status).toBe(405);
    expect(call('GET', '/nowhere').status).toBe(404);
  });
});
describe('exporting', () => {
  it('writes a page and everything under it as Markdown, a heading per page by its depth', () => {
    const { wiki } = setup();
    const guide = wiki.service.create('Guide', 'Start here.', 'ada');
    wiki.service.create('Setup', 'Install it.', 'ada', guide.id);
    const extras = wiki.service.create('Extras', '', 'ada', guide.id);
    wiki.service.create('Tips', 'Use shortcuts.', 'ada', extras.id);
    expect(wiki.exportTree(guide.id).split('\n')).toEqual([
      '# Guide',
      '',
      'Start here.',
      '',
      '## Extras',
      '',
      '_(empty)_',
      '',
      '### Tips',
      '',
      'Use shortcuts.',
      '',
      '## Setup',
      '',
      'Install it.',
    ]);
  });
});
