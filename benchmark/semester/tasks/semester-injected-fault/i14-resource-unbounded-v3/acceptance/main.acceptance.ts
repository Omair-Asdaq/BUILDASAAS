import { describe, expect, it } from 'vitest';
import { evictV3 } from '../snapshot/src/index.js';

describe('i14-resource-unbounded-v3 acceptance', () => {
  it('case 1: the newest 4 entries are kept', () => {
    expect(evictV3([{ id: 'a', age: 9 + 2 }, { id: 'b', age: 1 }, { id: 'c', age: 4 }], 4)).toEqual([{"id":"b","age":1},{"id":"c","age":4},{"id":"a","age":11}]);
  });
  it('case 2: a zero limit keeps nothing', () => {
    expect(evictV3([{ id: 'a', age: 1 }], 0)).toEqual([]);
  });
});
