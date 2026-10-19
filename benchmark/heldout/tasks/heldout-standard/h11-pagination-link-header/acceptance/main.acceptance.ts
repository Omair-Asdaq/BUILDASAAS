// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { paginationLinks } from '../snapshot/src/links.js';

const BASE = 'https://api.example.com/items';
const link = (page: number, rel: string, perPage = 10, base = BASE): string =>
  `<${base}?page=${String(page)}&per_page=${String(perPage)}>; rel="${rel}"`;

describe('pagination links', () => {
  it('lists first, prev, next and last in that order on a middle page', () => {
    expect(paginationLinks(BASE, 2, 10, 35)).toBe(
      [link(1, 'first'), link(1, 'prev'), link(3, 'next'), link(4, 'last')].join(', '),
    );
  });

  it('lists only what applies on the first and the last page', () => {
    expect(paginationLinks(BASE, 1, 10, 35)).toBe([link(2, 'next'), link(4, 'last')].join(', '));
    expect(paginationLinks(BASE, 4, 10, 35)).toBe([link(1, 'first'), link(3, 'prev')].join(', '));
    expect(paginationLinks(BASE, 2, 10, 20)).toBe([link(1, 'first'), link(1, 'prev')].join(', '));
  });

  it('gives no links for a single page, and treats no results as one page', () => {
    expect(paginationLinks(BASE, 1, 10, 5)).toBe('');
    expect(paginationLinks(BASE, 1, 10, 0)).toBe('');
  });

  it('replaces page and per_page and keeps every other parameter exactly as written', () => {
    const base = 'https://x.test/s?q=a%20b&page=9&sort=new&per_page=50';
    expect(paginationLinks(base, 1, 5, 6)).toBe(
      '<https://x.test/s?q=a%20b&sort=new&page=2&per_page=5>; rel="next", ' +
        '<https://x.test/s?q=a%20b&sort=new&page=2&per_page=5>; rel="last"',
    );
    expect(paginationLinks('https://x.test/s?page=3', 2, 1, 2)).toBe(
      '<https://x.test/s?page=1&per_page=1>; rel="first", <https://x.test/s?page=1&per_page=1>; rel="prev"',
    );
    expect(paginationLinks('https://x.test/s?pages=2&q=page', 1, 1, 2)).toBe(
      '<https://x.test/s?pages=2&q=page&page=2&per_page=1>; rel="next", ' +
        '<https://x.test/s?pages=2&q=page&page=2&per_page=1>; rel="last"',
    );
  });

  it('refuses a page it cannot serve', () => {
    expect(() => paginationLinks(BASE, 5, 10, 35)).toThrow(RangeError);
    expect(() => paginationLinks(BASE, 0, 10, 35)).toThrow(RangeError);
    expect(() => paginationLinks(BASE, 1, 0, 35)).toThrow(RangeError);
    expect(() => paginationLinks(BASE, 1.5, 10, 35)).toThrow(RangeError);
    expect(() => paginationLinks(BASE, 1, 10, -1)).toThrow(RangeError);
    expect(() => paginationLinks(BASE, 2, 10, 0)).toThrow(RangeError);
  });
});
