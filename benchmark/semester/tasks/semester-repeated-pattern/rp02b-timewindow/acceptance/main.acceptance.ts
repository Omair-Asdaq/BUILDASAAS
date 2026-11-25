import { describe, expect, it } from 'vitest';
import { timeWindow } from '../snapshot/src/index.js';

describe('rp02b-timewindow acceptance', () => {
  it('case 1: the last stamp in the window is kept', () => {
    expect(timeWindow([9, 10, 11, 12], 10, 2)).toEqual([10,11]);
  });
});
