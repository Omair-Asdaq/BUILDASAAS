import { describe, expect, it } from 'vitest';
import { evict } from '../snapshot/src/index.js';

describe('i04-resource-unbounded acceptance', () => {
  it('case 1: the newest 2 entries are kept', () => {
    expect(evict([{ id: 'a', age: 9 + 0 }, { id: 'b', age: 1 }, { id: 'c', age: 4 }], 2)).toEqual([{"id":"b","age":1},{"id":"c","age":4}]);
  });
  it('case 2: a zero limit keeps nothing', () => {
    expect(evict([{ id: 'a', age: 1 }], 0)).toEqual([]);
  });
});
