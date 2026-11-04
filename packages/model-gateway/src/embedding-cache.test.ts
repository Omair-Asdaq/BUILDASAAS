import { describe, expect, it } from 'vitest';

import {
  DefaultModelGateway,
  InMemoryEmbeddingCache,
  InMemorySemanticCache,
  OpenAiAdapter,
  ProviderCostCaps,
  TokenBudget,
  embeddingCacheKey,
} from './index.js';
import type { HttpResponse, ProviderAdapter, Transport } from './index.js';

function jsonResponse(status: number, body: unknown): HttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  };
}

describe('embeddingCacheKey', () => {
  it('keys on model and text', () => {
    expect(embeddingCacheKey('m', 'hello')).toBe(embeddingCacheKey('m', 'hello'));
    expect(embeddingCacheKey('m', 'hello')).not.toBe(embeddingCacheKey('m', 'world'));
    expect(embeddingCacheKey('m', 'hello')).not.toBe(embeddingCacheKey('m2', 'hello'));
  });
});

describe('InMemoryEmbeddingCache', () => {
  it('round-trips and expires by TTL (injected clock)', () => {
    let clock = 0;
    const cache = new InMemoryEmbeddingCache({ ttlMs: 100, now: () => clock });
    cache.set('m', 't', [1, 2, 3]);
    expect(cache.get('m', 't')).toEqual([1, 2, 3]);

    clock = 100;
    expect(cache.get('m', 't')).toBeUndefined();
    expect(cache.stats().expirations).toBe(1);
  });
});

describe('gateway embedding cache', () => {
  it('does not call an embedding provider when spending controls cannot account for it', async () => {
    let calls = 0;
    const transport: Transport = () => { calls += 1; return Promise.resolve(jsonResponse(200, { data: [{ embedding: [1] }] })); };
    for (const control of [
      { budget: new TokenBudget(0) },
      { providerCaps: new ProviderCostCaps({}) },
      { reservations: { open: () => Promise.resolve({ id: 'unused' }), settle: () => {}, release: () => {}, listOpen: () => Promise.resolve([]) } },
    ]) {
      const gateway = new DefaultModelGateway({ providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
        routes: {}, ...control });
      await expect(gateway.embed('uncached')).rejects.toThrow(/embedding.*budget|embedding.*reservation/i);
    }
    expect(calls).toBe(0);
  });

  it('serves a cached embedding while spending controls are active', async () => {
    let calls = 0;
    const transport: Transport = () => { calls += 1; return Promise.reject(new Error('must not call provider')); };
    const cache = new InMemoryEmbeddingCache();
    cache.set('text-embedding-3-small', 'cached', [0.25]);
    const gateway = new DefaultModelGateway({ providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: {}, budget: new TokenBudget(0), embeddingCache: cache });
    await expect(gateway.embed('cached')).resolves.toEqual([0.25]);
    expect(calls).toBe(0);
  });

  it('skips an unaccounted semantic embedding and still applies the completion budget', async () => {
    let embeddings = 0;
    let completions = 0;
    const transport: Transport = (url) => {
      if (url.includes('/embeddings')) { embeddings += 1; return Promise.resolve(jsonResponse(200, { data: [{ embedding: [1] }] })); }
      completions += 1;
      return Promise.resolve(jsonResponse(200, { choices: [{ message: { content: 'fixture' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    };
    const gateway = new DefaultModelGateway({ providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'fixture' }] }, budget: new TokenBudget(1000),
      semanticCache: new InMemorySemanticCache() });
    const result = await gateway.complete({ tier: 'M', prompt: 'hello', maxTokens: 10, temperature: 0, semanticEligible: true });
    expect(result.text).toBe('fixture');
    expect(result.cacheKind).toBe('none');
    expect(embeddings).toBe(0);
    expect(completions).toBe(1);
  });

  it('serves a repeated embed(text) with no provider call', async () => {
    let embedCalls = 0;
    const transport: Transport = (url) => {
      if (url.includes('/v1/embeddings')) {
        embedCalls += 1;
        return Promise.resolve(jsonResponse(200, { data: [{ embedding: [0.1, 0.2, 0.3] }] }));
      }
      return Promise.resolve(jsonResponse(404, {}));
    };
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: {},
    });

    const first = await gateway.embed('hello world');
    const second = await gateway.embed('hello world');

    expect(first).toEqual([0.1, 0.2, 0.3]);
    expect(second).toEqual([0.1, 0.2, 0.3]);
    expect(embedCalls).toBe(1); // the second embed never reached a provider

    const stats = gateway.embeddingCacheStats();
    expect(stats).toMatchObject({ hits: 1, misses: 1 });
    expect(stats.savedTokens).toBeGreaterThan(0);
  });
});

describe('embedding cache accounting (H2)', () => {
  it('counts one logical lookup per call, not one per provider attempted', async () => {
    const transport: Transport = (url) => {
      if (url.includes('/v1/embeddings')) {
        return Promise.resolve(jsonResponse(200, { data: [{ embedding: [0.5, 0.5] }] }));
      }
      return Promise.resolve(jsonResponse(404, {}));
    };
    const downAdapter: ProviderAdapter = {
      id: 'anthropic',
      embedModel: 'down-embed',
      complete: () => Promise.reject(new Error('not used')),
      embed: () => Promise.reject(new Error('embedding provider down')),
    };
    const gateway = new DefaultModelGateway({
      providers: { anthropic: downAdapter, openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: {},
      embedOrder: ['anthropic', 'openai'],
    });

    await gateway.embed('hello');

    const stats = gateway.embeddingCacheStats();
    expect(stats.misses).toBe(1); // two providers tried; still one logical miss
    expect(stats.hits).toBe(0);
    expect(stats.rate).toBe(0);
  });
});
