import { describe, expect, it } from 'vitest';
import { pageWindow } from '../snapshot/src/index.js';

describe('rp02a-pagewindow acceptance', () => {
  it('case 1: page one keeps its size', () => {
    expect(pageWindow([0,1,2,3,4,5], 1, 2)).toEqual([2,3]);
  });
});
