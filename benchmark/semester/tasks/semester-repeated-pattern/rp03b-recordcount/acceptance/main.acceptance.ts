import { describe, expect, it } from 'vitest';
import { recordCount } from '../snapshot/src/index.js';

describe('rp03b-recordcount acceptance', () => {
  it('case 1: two calls do not share state', () => {
    expect(((): unknown[] => [recordCount('a'), recordCount('b')])()).toEqual([{"a":1},{"b":1}]);
  });
});
