// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { listInvoicesUrl } from '../snapshot/src/client.js';
import { buildQuery, parseQuery } from '../snapshot/src/query.js';

describe('query strings keep falsy values and encode', () => {
  it('keeps zero, false and the empty string', () => {
    expect(buildQuery({ page: 0, archived: false, q: '' })).toBe('?archived=false&page=0&q=');
    expect(buildQuery({ ids: [1, 0], flags: [false] })).toBe('?flags=false&ids=1&ids=0');
  });

  it('still leaves out null, undefined and an empty array', () => {
    expect(buildQuery({ a: null, b: undefined, c: [] })).toBe('');
  });

  it('encodes keys and values', () => {
    expect(buildQuery({ q: 'R&D', note: 'a b=c' })).toBe('?note=a%20b%3Dc&q=R%26D');
    expect(buildQuery({ 'a b': 1 })).toBe('?a%20b=1');
    expect(buildQuery({ city: 'Zürich' })).toBe('?city=Z%C3%BCrich');
    expect(buildQuery({ tag: ['x', 'y&z'] })).toBe('?tag=x&tag=y%26z');
  });

  it('round-trips through parseQuery', () => {
    const params = { q: 'R&D = 100%', tag: ['a b', 'c&d'], empty: '' };
    expect(parseQuery(buildQuery(params))).toEqual(params);
  });

  it('builds the invoice list URL with the first page and a false filter', () => {
    expect(
      listInvoicesUrl('https://api.test/', { page: 0, archived: false, search: 'R&D', tags: ['a', 'b'] }),
    ).toBe('https://api.test/invoices?archived=false&page=0&q=R%26D&tag=a&tag=b');
  });
});
