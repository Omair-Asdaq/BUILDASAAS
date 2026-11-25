import { describe, expect, it } from 'vitest';
import { uniqueIds } from '../snapshot/src/index.js';

describe('rp09a-uniqueids acceptance', () => {
  it('case 1: first-seen order is kept', () => {
    expect(uniqueIds(['b', 'a', 'b'])).toEqual(["b","a"]);
  });
});
