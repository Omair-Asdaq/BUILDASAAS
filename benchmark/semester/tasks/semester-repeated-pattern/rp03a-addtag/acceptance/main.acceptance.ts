import { describe, expect, it } from 'vitest';
import { addTag } from '../snapshot/src/index.js';

describe('rp03a-addtag acceptance', () => {
  it('case 1: two calls do not share state', () => {
    expect(((): unknown[] => [addTag('a'), addTag('b')])()).toEqual([["a"],["b"]]);
  });
});
