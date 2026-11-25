import { describe, expect, it } from 'vitest';
import { sortBySize } from '../snapshot/src/index.js';

describe('rp06b-sortbysize acceptance', () => {
  it('case 1: 10kB is after 9kB', () => {
    expect(sortBySize(['10kB', '9kB', '1kB'])).toEqual(["1kB","9kB","10kB"]);
  });
});
