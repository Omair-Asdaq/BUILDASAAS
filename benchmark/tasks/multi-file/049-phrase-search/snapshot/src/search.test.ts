import { describe, expect, it } from 'vitest';

import { InvertedIndex } from './inverted-index.js';
import { parseQuery } from './query.js';
import { SearchEngine } from './search.js';
import { stem } from './stemmer.js';
import { tokenize } from './tokenizer.js';
import { editDistance } from './suggest.js';

function helpCentre(): SearchEngine {
  const engine = new SearchEngine();
  engine.put({
    id: 'a1',
    title: 'Reset your password',
    body: 'Open Settings, choose Security, and pick Reset password. We email a link that resets it.',
    tags: ['Account', 'security'],
  });
  engine.put({
    id: 'a2',
    title: 'Password rules',
    body: 'A password needs twelve characters. Reset tokens expire after an hour.',
    tags: ['security'],
  });
  engine.put({
    id: 'a3',
    title: 'Export your data',
    body: 'Exports are emailed as a zip file. Large exports take longer.',
    tags: ['data'],
  });
  engine.put({
    id: 'a4',
    title: 'Two-factor sign-in',
    body: 'Sign in with a code from your phone. If you lose the phone, reset two-factor from a recovery code.',
    tags: ['account', 'security'],
  });
  return engine;
}

describe('reading text', () => {
  it('stems word endings', () => {
    expect(['passwords', 'resetting', 'resets', 'emailed', 'policies', 'access', 'status', 'falling'].map(stem)).toEqual([
      'password',
      'reset',
      'reset',
      'email',
      'policy',
      'access',
      'status',
      'fall',
    ]);
  });

  it('keeps each word position and where it is in the text', () => {
    expect(tokenize('Reset, your PASSWORDS!')).toEqual([
      { term: 'reset', position: 0, start: 0, end: 5 },
      { term: 'your', position: 1, start: 7, end: 11 },
      { term: 'password', position: 2, start: 12, end: 21 },
    ]);
  });

  it('reads a query: plain, required, excluded and tag words', () => {
    expect(parseQuery('Resetting +password -tokens tag:Security sign-in')).toMatchObject({
      terms: ['reset', 'sign', 'in'],
      required: ['password'],
      excluded: ['token'],
      tags: ['security'],
    });
  });
});

describe('the index', () => {
  it('counts each term per field, and forgets a removed article', () => {
    const index = new InvertedIndex();
    index.add({ id: 'x', title: 'Reset password', body: 'reset it, reset all', tags: [] });
    expect(index.counts('reset', 'x')).toEqual({ title: 1, body: 2 });
    index.remove('x');
    expect(index.articlesWith('reset')).toEqual([]);
    expect(index.size).toBe(0);
  });
});

describe('searching', () => {
  it('ranks by weighted occurrences, a title word counting twice, then by id', () => {
    const page = helpCentre().search('reset');
    expect(page.results.map((result) => result.id)).toEqual(['a1', 'a2', 'a4']);
  });

  it('keeps required words and drops excluded ones', () => {
    const engine = helpCentre();
    expect(engine.search('reset +password').results.map((result) => result.id).sort()).toEqual(['a1', 'a2']);
    expect(engine.search('reset -password').results.map((result) => result.id)).toEqual(['a4']);
  });

  it('filters by tag, and lists a whole tag', () => {
    const engine = helpCentre();
    expect(engine.search('reset tag:account').results.map((result) => result.id).sort()).toEqual(['a1', 'a4']);
    expect(engine.search('tag:data').results.map((result) => result.id)).toEqual(['a3']);
    expect(engine.search('-reset').total).toBe(0);
  });

  it('pages results and counts tags over all of them', () => {
    const page = helpCentre().search('reset', { limit: 2, offset: 2 });
    expect(page.total).toBe(3);
    expect(page.results).toHaveLength(1);
    expect(page.page).toEqual({ page: 2, pages: 2, hasNext: false, hasPrevious: true });
    expect(page.facets).toEqual([
      { tag: 'security', count: 3 },
      { tag: 'account', count: 2 },
    ]);
  });

  it('sees an article as it was last put', () => {
    const engine = helpCentre();
    engine.put({ id: 'a3', title: 'Export your data', body: 'Reset nothing here.', tags: [] });
    expect(engine.search('zip').total).toBe(0);
    expect(engine.search('reset').total).toBe(4);
  });
});

describe('analytics', () => {
  it('counts the queries people run, and the ones that found nothing', () => {
    const engine = helpCentre();
    for (const query of ['reset', 'Reset ', 'zip', 'billing', 'billing', 'reset']) {
      engine.search(query);
    }
    expect(engine.analytics.topQueries(2)).toEqual([
      { text: 'reset', searches: 3 },
      { text: 'billing', searches: 2 },
    ]);
    expect(engine.analytics.zeroResults()).toEqual([{ text: 'billing', searches: 2 }]);
  });
});

describe('snippets and suggestions', () => {
  it('mark the matched words around the first one', () => {
    const [first] = helpCentre().search('emailed reset').results;
    expect(first?.id).toBe('a1');
    expect(first?.snippet).toBe('… Settings, choose Security, and pick <mark>Reset</mark> password. We <mark>email</mark> a link …');
  });

  it('suggest a known word for an unknown one', () => {
    expect(editDistance('pasword', 'password')).toBe(1);
    const page = helpCentre().search('pasword exprt');
    expect(page.total).toBe(0);
    expect(page.didYouMean).toBe('password export');
  });
});
