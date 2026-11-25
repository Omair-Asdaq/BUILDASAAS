import { describe, expect, it } from 'vitest';
import { dedupe } from '../snapshot/src/index.js';

describe('f10-dedupe acceptance', () => {
  it('case 1: first occurrence order is kept (v0)', () => {
    expect(dedupe(['b', 'a', 'b', 'c0'])).toEqual(["b","a","c0"]);
  });
  it('case 2: an empty list', () => {
    expect(dedupe([])).toEqual([]);
  });
});
