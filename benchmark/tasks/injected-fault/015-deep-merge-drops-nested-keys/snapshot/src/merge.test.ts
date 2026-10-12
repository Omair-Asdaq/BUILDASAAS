import { describe, expect, it } from 'vitest';

import { deepMerge } from './merge.js';

describe('deepMerge', () => {
  it('merges two flat objects', () => {
    expect(deepMerge({ a: 1, b: 2 }, { b: 3 })).toEqual({ a: 1, b: 3 });
  });

  it('adds a key the patch introduces', () => {
    expect(deepMerge({ a: 1 }, { c: 4 })).toEqual({ a: 1, c: 4 });
  });
});
