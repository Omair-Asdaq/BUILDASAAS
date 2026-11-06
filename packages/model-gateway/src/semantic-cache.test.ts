import { describe, expect, it } from 'vitest';

import {
  DefaultModelGateway,
  InMemorySemanticCache,
  cosineSimilarity,
  semanticGatesPass,
} from './index.js';
import type {
  CompletionRequest,
  CompletionResult,
  ProviderAdapter,
  ProviderCompletionRequest,
  ProviderCompletionResponse,
  RouteTarget,
} from './index.js';

/** The route the entry was produced by; part of the namespace since Phase 3b. */
const TARGET: RouteTarget = { provider: 'openai', model: 'fake-model' };

function result(text: string): CompletionResult {
  return {
    text,
    provider: 'openai',
    model: 'fake-model',
    tokensIn: 100,
    tokensOut: 20,
    reasoningTokens: null,
    cached: false,
    cacheKind: 'none',
    similarity: null,
    costUsd: 0.0006,
    latencyMs: 5,
    finishReason: null,
  };
}

class FakeAdapter implements ProviderAdapter {
  readonly id = 'openai' as const;
  readonly embedModel = 'fake-embed';
  completeCalls = 0;
  embedCalls = 0;

  constructor(private readonly embedOf: (text: string) => number[]) {}

  complete(_request: ProviderCompletionRequest): Promise<ProviderCompletionResponse> {
    this.completeCalls += 1;
    return Promise.resolve({ text: 'generated', tokensIn: 100, tokensOut: 20, reasoningTokens: null, finishReason: null });
  }

  embed(text: string): Promise<number[]> {
    this.embedCalls += 1;
    return Promise.resolve(this.embedOf(text));
  }
}

function gatewayWith(adapter: FakeAdapter): DefaultModelGateway {
  return new DefaultModelGateway({
    providers: { openai: adapter },
    routes: { M: [{ provider: 'openai', model: 'fake-model' }] },
    semanticCache: new InMemorySemanticCache({ threshold: 0.97 }),
    pricing: [{ provider: 'openai', model: 'fake-model', inputPerMillion: 3, outputPerMillion: 15 }],
  });
}

const base = { tier: 'M' as const, promptVersion: 'p1', maxTokens: 100 };

describe('cosineSimilarity', () => {
  it('does not perform an unguarded embedding for a guarded completion', async () => {
    const adapter = new FakeAdapter(() => [1, 0]);
    const gateway = gatewayWith(adapter);
    await expect(gateway.complete({ ...base, prompt: 'guarded', temperature: 0, semanticEligible: true,
      beforeProviderAttempt: () => undefined })).rejects.toThrow(/embedding attempts are not guarded/);
    expect(adapter.embedCalls).toBe(0);
    expect(adapter.completeCalls).toBe(0);
  });

  it('is 1 for identical vectors and 0 for orthogonal ones', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1, 10);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 10);
  });

  it('returns the incomparable sentinel for a degenerate vector (B2)', () => {
    // 0 is a legitimate cosine for orthogonal vectors, so it cannot double as "no comparison".
    expect(cosineSimilarity([], [])).toBe(-1);
    expect(cosineSimilarity([0, 0], [1, 0])).toBe(-1);
  });
});

describe('semantic gates', () => {
  const eligible: CompletionRequest = { ...base, prompt: 'x', temperature: 0, semanticEligible: true };

  it('requires explicit opt-in', () => {
    expect(semanticGatesPass({ ...eligible, semanticEligible: false })).toBe(false);
    expect(semanticGatesPass({ ...base, prompt: 'x', temperature: 0 })).toBe(false);
  });

  it('requires deterministic decoding (temperature 0 or a seed)', () => {
    expect(semanticGatesPass(eligible)).toBe(true);
    expect(semanticGatesPass({ ...eligible, temperature: 0.7 })).toBe(false);
    expect(semanticGatesPass({ ...eligible, temperature: 0.7, seed: 42 })).toBe(true);
  });
});

describe('semantic embedding source', () => {
  it('does not reuse a fallback-space answer after the primary embedding provider recovers', async () => {
    let attempts = 0;
    const primary: ProviderAdapter = { id: 'anthropic', embedModel: 'shared-name',
      complete: () => Promise.reject(new Error('not used')),
      embed: () => { attempts += 1; return attempts === 1
        ? Promise.reject(new Error('temporary outage')) : Promise.resolve([1, 0]); } };
    const completion = new FakeAdapter(() => [1, 0]);
    const gateway = new DefaultModelGateway({ providers: { anthropic: primary, openai: completion },
      routes: { M: [TARGET] }, embedOrder: ['anthropic', 'openai'], semanticCache: new InMemorySemanticCache() });
    const first = await gateway.complete({ ...base, prompt: 'first', temperature: 0, semanticEligible: true });
    const second = await gateway.complete({ ...base, prompt: 'second', temperature: 0, semanticEligible: true });
    const third = await gateway.complete({ ...base, prompt: 'third', temperature: 0, semanticEligible: true });
    expect([first.cacheKind, second.cacheKind, third.cacheKind]).toEqual(['none', 'none', 'semantic']);
    expect(completion.completeCalls).toBe(2);
  });
});

describe('InMemorySemanticCache', () => {
  it.each([Number.NaN, Number.POSITIVE_INFINITY, -0.1, 0, 1.01])(
    'rejects invalid similarity threshold %s instead of returning unrelated hits', (threshold) => {
      expect(() => new InMemorySemanticCache({ threshold })).toThrow(/threshold must be finite/);
    },
  );

  it('allows the exact-similarity threshold', () => {
    expect(() => new InMemorySemanticCache({ threshold: 1 })).not.toThrow();
  });

  it('separates requests with different reasoning effort', () => {
    const cache = new InMemorySemanticCache();
    const request: CompletionRequest = { ...base, prompt: 'x', temperature: 0, semanticEligible: true,
      reasoningEffort: 'low' };
    cache.insert(request, [1, 0], TARGET, result('low'));
    expect(cache.lookup({ ...request, prompt: 'y', reasoningEffort: 'high' }, [1, 0], TARGET)).toBeUndefined();
    expect(cache.lookup({ ...base, prompt: 'y', temperature: 0, semanticEligible: true }, [1, 0], TARGET)).toBeUndefined();
    expect(cache.lookup({ ...request, prompt: 'y' }, [1, 0], TARGET)?.result.text).toBe('low');
  });

  it('never compares identical coordinates from different embedding spaces', () => {
    const cache = new InMemorySemanticCache();
    const request: CompletionRequest = { ...base, prompt: 'x', temperature: 0, semanticEligible: true };
    cache.insert(request, [1, 0], TARGET, result('a'), 'fallback');
    expect(cache.lookup({ ...request, prompt: 'y' }, [1, 0], TARGET, 'primary')).toBeUndefined();
    expect(cache.lookup({ ...request, prompt: 'y' }, [1, 0], TARGET, 'fallback')?.result.text).toBe('a');
  });

  it('never returns a hit when the gates fail, even at identical embeddings', () => {
    const cache = new InMemorySemanticCache();
    cache.insert({ ...base, prompt: 'x', temperature: 0, semanticEligible: true }, [1, 0], TARGET, result('a'));
    expect(cache.lookup({ ...base, prompt: 'y', temperature: 0.7, semanticEligible: true }, [1, 0], TARGET)).toBeUndefined();
    expect(cache.lookup({ ...base, prompt: 'y', temperature: 0, semanticEligible: false }, [1, 0], TARGET)).toBeUndefined();
  });

  it('respects the similarity threshold and the namespace', () => {
    const cache = new InMemorySemanticCache({ threshold: 0.97 });
    const request: CompletionRequest = { ...base, prompt: 'x', temperature: 0, semanticEligible: true };
    cache.insert(request, [1, 0], TARGET, result('a'));

    expect(cache.lookup({ ...request, prompt: 'y' }, [0, 1], TARGET)).toBeUndefined();
    const hit = cache.lookup({ ...request, prompt: 'y' }, [1, 0], TARGET);
    expect(hit?.similarity).toBeCloseTo(1, 10);
    expect(hit?.result.text).toBe('a');

    // A different scope / tier / system / promptVersion / route is a different namespace.
    expect(cache.lookup({ ...request, prompt: 'y', cacheScope: 'other' }, [1, 0], TARGET)).toBeUndefined();
    expect(cache.lookup({ ...request, prompt: 'y', promptVersion: 'p2' }, [1, 0], TARGET)).toBeUndefined();
    expect(
      cache.lookup({ ...request, prompt: 'y' }, [1, 0], { provider: 'anthropic', model: 'claude-haiku-4-5' }),
    ).toBeUndefined();
    expect(
      cache.lookup({ ...request, prompt: 'y' }, [1, 0], { provider: 'openai', model: 'gpt-4.1' }),
    ).toBeUndefined();
  });

  it('never serves a JSON-mode entry to a plain request (the format is part of the namespace)', () => {
    const cache = new InMemorySemanticCache({ threshold: 0.97 });
    const jsonMode: CompletionRequest = {
      ...base,
      prompt: 'x',
      temperature: 0,
      semanticEligible: true,
      responseFormat: { type: 'json_object' },
    };
    cache.insert(jsonMode, [1, 0], TARGET, result('json'));

    // Same prompt, same embedding, but no responseFormat: a different reply, so a different namespace.
    expect(
      cache.lookup({ ...base, prompt: 'x', temperature: 0, semanticEligible: true }, [1, 0], TARGET),
    ).toBeUndefined();
    expect(cache.lookup(jsonMode, [1, 0], TARGET)?.result.text).toBe('json');
  });

  it('separates entries that differ only by seed', () => {
    const cache = new InMemorySemanticCache({ threshold: 0.97 });
    cache.insert({ ...base, prompt: 'x', temperature: 0, semanticEligible: true, seed: 1 }, [1, 0], TARGET, result('one'));
    expect(
      cache.lookup({ ...base, prompt: 'x', temperature: 0, semanticEligible: true, seed: 2 }, [1, 0], TARGET),
    ).toBeUndefined();
  });
});

describe('gateway semantic cache (opt-in, hard-gated)', () => {
  it('misses when the embedding is below the threshold', async () => {
    const adapter = new FakeAdapter((text) => (text === 'a' ? [1, 0] : [0, 1]));
    const gateway = gatewayWith(adapter);

    await gateway.complete({ ...base, prompt: 'a', temperature: 0, semanticEligible: true });
    const second = await gateway.complete({ ...base, prompt: 'b', temperature: 0, semanticEligible: true });

    expect(second.cached).toBe(false);
    expect(second.cacheKind).toBe('none');
    expect(adapter.completeCalls).toBe(2);
  });

  it('hits at/above the threshold with all gates, marked semantic and non-replayable', async () => {
    const adapter = new FakeAdapter(() => [1, 0]);
    const gateway = gatewayWith(adapter);

    const first = await gateway.complete({ ...base, prompt: 'a', temperature: 0, semanticEligible: true });
    const second = await gateway.complete({ ...base, prompt: 'a slightly different prompt', temperature: 0, semanticEligible: true });

    expect(first.cacheKind).toBe('none');
    expect(second.cached).toBe(true);
    expect(second.cacheKind).toBe('semantic');
    expect(second.similarity).toBeCloseTo(1, 10);
    expect(second.costUsd).toBe(0);
    expect(adapter.completeCalls).toBe(1); // the near-duplicate never reached a provider

    const stats = gateway.cacheStats();
    expect(stats.hits).toBe(1);
    expect(stats.savedUsd).toBeCloseTo(0.0006, 10);
    expect(gateway.cacheStats().savedTokens).toBe(120);
  });

  it('is a replay boundary only for exact hits, never for semantic ones', async () => {
    const adapter = new FakeAdapter(() => [1, 0]);
    const gateway = gatewayWith(adapter);

    await gateway.complete({ ...base, prompt: 'a', temperature: 0, semanticEligible: true });
    const exact = await gateway.complete({ ...base, prompt: 'a', temperature: 0, semanticEligible: true });
    const semantic = await gateway.complete({ ...base, prompt: 'b', temperature: 0, semanticEligible: true });

    expect(exact.cacheKind).toBe('exact');
    expect(semantic.cacheKind).toBe('semantic');
    expect(exact.cacheKind).not.toBe(semantic.cacheKind);
  });
});

describe('semantic cache comparability (B2)', () => {
  const req = (prompt: string): CompletionRequest => ({
    tier: 'M',
    prompt,
    promptVersion: 'p1',
    maxTokens: 100,
    temperature: 0,
    semanticEligible: true,
  });

  it('never scores vectors of different dimensions', () => {
    expect(cosineSimilarity([1, 0, 0], [1, 0])).toBe(-1);
  });

  it('never scores a non-finite vector', () => {
    expect(cosineSimilarity([1, Number.NaN], [1, 0])).toBe(-1);
    expect(cosineSimilarity([1, Number.POSITIVE_INFINITY], [1, 0])).toBe(-1);
  });

  it('refuses a hit when the query embedding has different dimensions', () => {
    const cache = new InMemorySemanticCache({ maxEntries: 4 });
    cache.insert(req('a'), [1, 0, 0], TARGET, result('A'));
    expect(cache.lookup(req('a'), [1, 0], TARGET)).toBeUndefined();
  });
});

describe('semantic cache bounds (B6)', () => {
  let clock = 0;
  const req = (prompt: string): CompletionRequest => ({
    tier: 'M',
    prompt,
    promptVersion: 'p1',
    maxTokens: 100,
    temperature: 0,
    semanticEligible: true,
  });

  it('evicts the least recently used entry, not the oldest', () => {
    clock = 0;
    const cache = new InMemorySemanticCache({ maxEntries: 2, threshold: 0.9, now: () => clock });
    cache.insert(req('a'), [1, 0], TARGET, result('A'));
    clock = 1;
    cache.insert(req('b'), [0, 1], TARGET, result('B'));

    clock = 2;
    expect(cache.lookup(req('a'), [1, 0], TARGET)).toBeDefined(); // touch a → a is now MRU

    clock = 3;
    cache.insert(req('c'), [1, 0], TARGET, result('C')); // must evict b (LRU), not a

    expect(cache.size).toBe(2);
    expect(cache.lookup(req('b'), [0, 1], TARGET)).toBeUndefined();
    expect(cache.lookup(req('a'), [1, 0], TARGET)).toBeDefined();
  });

  it('expires entries by TTL', () => {
    clock = 0;
    const cache = new InMemorySemanticCache({ ttlMs: 100, now: () => clock });
    cache.insert(req('a'), [1, 0], TARGET, result('A'));
    expect(cache.lookup(req('a'), [1, 0], TARGET)).toBeDefined();

    clock = 100;
    expect(cache.lookup(req('a'), [1, 0], TARGET)).toBeUndefined();
  });
});
