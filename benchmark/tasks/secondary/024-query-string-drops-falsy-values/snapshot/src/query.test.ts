import { describe, expect, it } from 'vitest';

import { listInvoicesUrl } from './client.js';
import { buildQuery, parseQuery } from './query.js';

describe('query strings', () => {
  it('sorts keys and skips missing values', () => {
    expect(buildQuery({ b: 2, a: 'x', c: undefined, d: null })).toBe('?a=x&b=2');
  });

  it('repeats the key of an array', () => {
    expect(buildQuery({ tag: ['red', 'blue'] })).toBe('?tag=red&tag=blue');
  });

  it('parses repeated keys into an array', () => {
    expect(parseQuery('?a=1&a=2&b=x')).toEqual({ a: ['1', '2'], b: 'x' });
  });

  it('builds the invoice list URL', () => {
    expect(listInvoicesUrl('https://api.test/', { page: 2, search: 'acme' })).toBe(
      'https://api.test/invoices?page=2&q=acme',
    );
  });
});
