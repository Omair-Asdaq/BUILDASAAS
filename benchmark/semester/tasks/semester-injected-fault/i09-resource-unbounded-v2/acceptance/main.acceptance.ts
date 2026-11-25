import { describe, expect, it } from 'vitest';
import { evictV2 } from '../snapshot/src/index.js';

describe('i09-resource-unbounded-v2 acceptance', () => {
  it('case 1: the newest 3 entries are kept', () => {
    expect(evictV2([{ id: 'a', age: 9 + 1 }, { id: 'b', age: 1 }, { id: 'c', age: 4 }], 3)).toEqual([{"id":"b","age":1},{"id":"c","age":4},{"id":"a","age":10}]);
  });
  it('case 2: a zero limit keeps nothing', () => {
    expect(evictV2([{ id: 'a', age: 1 }], 0)).toEqual([]);
  });
});
