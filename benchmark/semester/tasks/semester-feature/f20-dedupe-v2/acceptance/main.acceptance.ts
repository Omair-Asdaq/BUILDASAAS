import { describe, expect, it } from 'vitest';
import { dedupeV2 } from '../snapshot/src/index.js';

describe('f20-dedupe-v2 acceptance', () => {
  it('case 1: first occurrence order is kept (v1)', () => {
    expect(dedupeV2(['b', 'a', 'b', 'c1'])).toEqual(["b","a","c1"]);
  });
  it('case 2: an empty list', () => {
    expect(dedupeV2([])).toEqual([]);
  });
});
