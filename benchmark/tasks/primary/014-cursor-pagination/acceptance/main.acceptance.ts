// Hidden acceptance test for 014-cursor-pagination. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { paginate } from '../snapshot/src/paginate.js';

const rows = [
  { id: 'd', amount: 4 },
  { id: 'a', amount: 1 },
  { id: 'c', amount: 3 },
  { id: 'b', amount: 2 },
];

describe('paginate', () => {
  it('returns the first page in id order, with the last id as the cursor', () => {
    expect(paginate(rows, { limit: 2 })).toEqual({
      items: [
        { id: 'a', amount: 1 },
        { id: 'b', amount: 2 },
      ],
      nextCursor: 'b',
    });
  });

  it('walks every row exactly once across pages, and ends with a null cursor', () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = paginate(rows, cursor === undefined ? { limit: 2 } : { limit: 2, cursor });
      seen.push(...page.items.map((row) => row.id));
      if (page.nextCursor === null) {
        break;
      }
      cursor = page.nextCursor;
    }
    expect(seen).toEqual(['a', 'b', 'c', 'd']);
    expect(paginate(rows, { limit: 4 }).nextCursor).toBeNull();
  });

  it('answers with nothing, and a null cursor, when the cursor is the last row', () => {
    expect(paginate(rows, { limit: 2, cursor: 'd' })).toEqual({ items: [], nextCursor: null });
  });

  it('pages the same way whatever order the rows arrive in', () => {
    expect(paginate([...rows].reverse(), { limit: 2 }).items.map((row) => row.id)).toEqual(['a', 'b']);
  });

  it('refuses a limit that is not a positive integer', () => {
    expect(() => paginate(rows, { limit: 0 })).toThrow();
    expect(() => paginate(rows, { limit: 1.5 })).toThrow();
  });

  it('refuses a cursor no row could have produced', () => {
    expect(() => paginate(rows, { limit: 2, cursor: 'not-a-row' })).toThrow();
  });
});
