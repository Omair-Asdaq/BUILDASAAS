import { describe, expect, it } from 'vitest';

import { InMemoryCompletionCache, TtlLruCache, cacheKey, completionCacheKey } from './index.js';
import type { CompletionResult } from './index.js';

function result(text: string): CompletionResult {
  return {
    text,
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    tokensIn: 1,
    tokensOut: 2,
    reasoningTokens: null,
    cached: false,
    cacheKind: 'none',
    similarity: null,
    costUsd: 0.5,
    latencyMs: 10,
    finishReason: null,
  };
}

describe('TtlLruCache', () => {
  it('expires an entry once the TTL elapses (injected clock)', () => {
    let clock = 0;
    const cache = new TtlLruCache<number>({ ttlMs: 1000, now: () => clock });
    cache.set('a', 1);

    clock = 500;
    expect(cache.get('a')).toBe(1);

    clock = 1500;
    expect(cache.get('a')).toBeUndefined();

    const stats = cache.stats();
    expect(stats.hits).toBe(1);
    expect(stats.misses).toBe(1);
    expect(stats.expirations).toBe(1);
    expect(stats.size).toBe(0);
  });

  it('evicts the least-recently-used entry when full', () => {
    const cache = new TtlLruCache<number>({ maxEntries: 2, now: () => 0 });
    cache.set('a', 1);
    cache.set('b', 2);
    cache.get('a'); // touch a → a is most-recently-used, b is LRU
    cache.set('c', 3);

    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
    expect(cache.stats().evictions).toBe(1);
    expect(cache.size).toBe(2);
  });

  it('invalidates by predicate and reports the count', () => {
    const cache = new TtlLruCache<number>({ now: () => 0 });
    cache.set('user:1:a', 1);
    cache.set('user:1:b', 2);
    cache.set('user:2:a', 3);

    expect(cache.invalidate((key) => key.startsWith('user:1:'))).toBe(2);
    expect(cache.size).toBe(1);
    expect(cache.get('user:2:a')).toBe(3);
  });

  it('clears everything', () => {
    const cache = new TtlLruCache<number>({ now: () => 0 });
    cache.set('a', 1);
    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.get('a')).toBeUndefined();
  });

  it('defaults are bounded (maxEntries default applied)', () => {
    const cache = new TtlLruCache<number>({ now: () => 0 });
    for (let i = 0; i < 1500; i += 1) {
      cache.set(`k${i}`, i);
    }
    expect(cache.size).toBe(1000);
  });
});

describe('cacheKey scope isolation', () => {
  const base = { tier: 'M' as const, prompt: 'hi', promptVersion: 'p1' };

  it('includes cacheScope so a hit cannot cross scopes', () => {
    expect(cacheKey({ ...base, cacheScope: 'project-a' })).not.toBe(
      cacheKey({ ...base, cacheScope: 'project-b' }),
    );
    expect(cacheKey({ ...base, cacheScope: 'project-a' })).toBe(
      cacheKey({ ...base, cacheScope: 'project-a' }),
    );
  });
});

/** Phase 3b: the provider and the model are part of the identity, not just the request. */
describe('completionCacheKey is scoped to the answering route', () => {
  const request = { tier: 'M' as const, prompt: 'hi', promptVersion: 'p1' };

  it('differs by provider, and by model behind one provider', () => {
    const anthropic = completionCacheKey(request, { provider: 'anthropic', model: 'claude-sonnet-4-5' });
    const openai = completionCacheKey(request, { provider: 'openai', model: 'gpt-5' });
    const otherModel = completionCacheKey(request, { provider: 'anthropic', model: 'claude-opus-4-1' });

    expect(new Set([anthropic, openai, otherModel]).size).toBe(3);
    expect(anthropic).toBe(
      completionCacheKey(request, { provider: 'anthropic', model: 'claude-sonnet-4-5' }),
    );
  });

  it('still differs when the request differs', () => {
    const target = { provider: 'anthropic' as const, model: 'claude-sonnet-4-5' };
    expect(completionCacheKey({ ...request, prompt: 'different' }, target)).not.toBe(
      completionCacheKey(request, target),
    );
  });
});

describe('InMemoryCompletionCache wrapper', () => {
  it('round-trips through the bounded cache and stays bounded', () => {
    const cache = new InMemoryCompletionCache({ maxEntries: 1, now: () => 0 });
    cache.set('a', result('one'));
    cache.set('b', result('two'));
    expect(cache.size).toBe(1);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('b')?.text).toBe('two');
    expect(cache.stats().evictions).toBe(1);
  });
});

describe('TtlLruCache configuration (B3)', () => {
  it('rejects a non-positive maxEntries instead of silently dropping everything', () => {
    expect(() => new TtlLruCache<number>({ maxEntries: 0 })).toThrow(/maxEntries/);
    expect(() => new TtlLruCache<number>({ maxEntries: -1 })).toThrow(/maxEntries/);
    expect(() => new TtlLruCache<number>({ maxEntries: 1.5 })).toThrow(/maxEntries/);
  });

  it('rejects a non-positive ttl', () => {
    expect(() => new TtlLruCache<number>({ ttlMs: 0 })).toThrow(/ttlMs/);
    expect(() => new TtlLruCache<number>({ ttlMs: Number.NaN })).toThrow(/ttlMs/);
  });

  it('keeps the newest entry when capped at one', () => {
    const cache = new TtlLruCache<number>({ maxEntries: 1, now: () => 0 });
    cache.set('a', 1);
    cache.set('b', 2);
    expect(cache.size).toBe(1);
    expect(cache.get('b')).toBe(2);
  });
});
