// Hidden acceptance test for 010-stale-tag-invalidation. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { TaggedCache } from '../snapshot/src/cache.js';

describe('tag invalidation', () => {
  it('re-loads a key whose tag was invalidated', async () => {
    let version = 1;
    const cache = new TaggedCache<string>(() => Promise.resolve(`v${version}`));
    cache.put({ key: 'a', value: 'v1', tags: ['tenant-1'] });
    expect(await cache.get('a')).toBe('v1');
    version = 2;
    cache.invalidate('tenant-1');
    expect(await cache.get('a')).toBe('v2');
  });

  it('leaves the entries of other tags alone', async () => {
    const cache = new TaggedCache<string>(() => Promise.resolve('loaded'));
    cache.put({ key: 'a', value: 'a-1', tags: ['t1'] });
    cache.put({ key: 'b', value: 'b-1', tags: ['t2'] });
    cache.invalidate('t1');
    expect(await cache.get('b')).toBe('b-1');
    expect(await cache.get('a')).toBe('loaded');
  });

  it('reports the entries it is still holding', () => {
    const cache = new TaggedCache<string>(() => Promise.resolve('loaded'));
    cache.put({ key: 'a', value: 'a', tags: ['t'] });
    cache.invalidate('t');
    expect(cache.size()).toBe(0);
  });

  it('still loads an unseen key once while nothing has been invalidated', async () => {
    let loads = 0;
    const cache = new TaggedCache<string>(() => {
      loads += 1;
      return Promise.resolve('loaded');
    });
    expect(await cache.get('a')).toBe('loaded');
    expect(await cache.get('a')).toBe('loaded');
    expect(loads).toBe(1);
  });
});