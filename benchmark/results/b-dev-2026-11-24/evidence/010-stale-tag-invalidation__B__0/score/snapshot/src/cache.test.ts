import { describe, expect, it } from 'vitest';

import { TaggedCache } from './cache.js';

describe('TaggedCache', () => {
  it('loads an unseen key once and answers from the cache afterwards', async () => {
    let loads = 0;
    const cache = new TaggedCache<string>(() => {
      loads += 1;
      return Promise.resolve('loaded');
    });
    expect(await cache.get('a')).toBe('loaded');
    expect(await cache.get('a')).toBe('loaded');
    expect(loads).toBe(1);
  });

  it('holds one entry per put', () => {
    const cache = new TaggedCache<string>(() => Promise.resolve('loaded'));
    cache.put({ key: 'a', value: 'kept', tags: ['t1', 't2'] });
    expect(cache.size()).toBe(1);
  });
});