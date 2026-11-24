import { describe, expect, it } from 'vitest';

import { Store } from './store.js';

describe('Store', () => {
  it('reads rows back in id order', () => {
    const store = new Store();
    store.add({ id: 'b', amount: 2 });
    store.add({ id: 'a', amount: 1 });
    expect(store.all().map((row) => row.id)).toEqual(['a', 'b']);
  });

  it('keeps one row per id', () => {
    const store = new Store();
    store.add({ id: 'a', amount: 1 });
    store.add({ id: 'a', amount: 5 });
    expect(store.all()).toEqual([{ id: 'a', amount: 5 }]);
  });
});
