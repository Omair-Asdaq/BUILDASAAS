import { describe, expect, it } from 'vitest';
import { evictV4 } from '../snapshot/src/index.js';

describe('i19-resource-unbounded-v4 acceptance', () => {
  it('case 1: the newest 5 entries are kept', () => {
    expect(evictV4([{ id: 'a', age: 9 + 3 }, { id: 'b', age: 1 }, { id: 'c', age: 4 }], 5)).toEqual([{"id":"b","age":1},{"id":"c","age":4},{"id":"a","age":12}]);
  });
  it('case 2: a zero limit keeps nothing', () => {
    expect(evictV4([{ id: 'a', age: 1 }], 0)).toEqual([]);
  });
});
