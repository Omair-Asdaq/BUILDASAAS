import { DefaultModelGateway, TokenBudget } from '@buildasaas/model-gateway';
import type { ProviderAdapter, ProviderCompletionRequest, ProviderCompletionResponse } from '@buildasaas/model-gateway';
import { describe, expect, it } from 'vitest';

import { modelPlanner, modelVerifier, parseDistribution, parseStages, splitPlan } from './index.js';
import type { Verifier } from './index.js';

class FakeAdapter implements ProviderAdapter {
  readonly id = 'openai' as const;
  calls = 0;

  constructor(private readonly respond: (request: ProviderCompletionRequest) => string) {}

  complete(request: ProviderCompletionRequest): Promise<ProviderCompletionResponse> {
    this.calls += 1;
    return Promise.resolve({ text: this.respond(request), tokensIn: 5, tokensOut: 5, reasoningTokens: null, finishReason: null });
  }

  embed(): Promise<number[]> {
    return Promise.resolve([]);
  }
}

function gatewayWith(adapter: ProviderAdapter, budget?: TokenBudget): DefaultModelGateway {
  return new DefaultModelGateway({
    providers: { openai: adapter },
    routes: { S: [{ provider: 'openai', model: 'fake' }] },
    ...(budget === undefined ? {} : { budget }),
  });
}

/** Deterministic fallback that records that it was used. */
function fallbackVerifier(score: number): Verifier & { calls: number } {
  const verifier = {
    calls: 0,
    distribution: (_id: string, _content: string, _criterion: string, granularity: number) => {
      verifier.calls += 1;
      const distribution = new Array<number>(granularity).fill(0);
      const index = Math.min(granularity - 1, Math.max(0, Math.round(score * granularity) - 1));
      distribution[index] = 1;
      return Promise.resolve(distribution);
    },
  };
  return verifier;
}

describe('parseDistribution', () => {
  it('normalises a valid distribution', () => {
    const parsed = parseDistribution('2 2 6', 3);
    expect(parsed).toEqual([0.2, 0.2, 0.6]);
  });

  it('rejects the wrong length, non-numbers and all-zero output', () => {
    expect(parseDistribution('1 2', 3)).toBeUndefined();
    expect(parseDistribution('n/a', 3)).toBeUndefined();
    expect(parseDistribution('0 0 0', 3)).toBeUndefined();
  });

  it('cannot be driven to NaN by a hostile response', () => {
    // Only `0` and `1` survive the finite-and-non-negative filter (two tokens, not three), so the
    // hostile string is rejected outright rather than producing a NaN-bearing distribution.
    expect(parseDistribution('NaN Infinity -1 0 1', 3)).toBeUndefined();
    // A well-formed count whose tokens are all non-numbers is likewise refused.
    expect(parseDistribution('foo bar baz', 3)).toBeUndefined();
  });
});

describe('parseStages', () => {
  it('accepts a JSON array of slugs and caps the length', () => {
    expect(parseStages('["scope","collect","score"]', 8)).toEqual(['scope', 'collect', 'score']);
    expect(parseStages('["a","b","c","d"]', 2)).toEqual(['a', 'b']);
  });

  it('drops non-strings and non-slug entries', () => {
    expect(parseStages('["ok", 3, "has space", "UP", "with.dot"]', 8)).toEqual(['ok']);
  });

  it('returns nothing for unparseable text', () => {
    expect(parseStages('I cannot help with that', 8)).toEqual([]);
    expect(parseStages('[not json]', 8)).toEqual([]);
  });
});

describe('modelVerifier', () => {
  it('uses a normalised distribution when the model answers well', async () => {
    const adapter = new FakeAdapter(() => '0.1 0.2 0.7');
    const verifier = modelVerifier(gatewayWith(adapter), { fallback: fallbackVerifier(0.5) });

    const distribution = await verifier.distribution('c1', 'the artifact', 'output', 3);
    expect(distribution).toEqual([0.1, 0.2, 0.7]);
    expect(adapter.calls).toBe(1);
  });

  it('falls back on a malformed response', async () => {
    const adapter = new FakeAdapter(() => 'I think it is quite good');
    const fallback = fallbackVerifier(0.9);
    const verifier = modelVerifier(gatewayWith(adapter), { fallback });

    const distribution = await verifier.distribution('c1', 'the artifact', 'output', 5);
    expect(fallback.calls).toBe(1);
    expect(distribution.reduce((sum, value) => sum + value, 0)).toBeCloseTo(1, 10);
  });

  it('falls back when the provider throws', async () => {
    const adapter: ProviderAdapter = {
      id: 'openai',
      complete: () => Promise.reject(new Error('provider down')),
      embed: () => Promise.resolve([]),
    };
    const fallback = fallbackVerifier(0.7);
    const verifier = modelVerifier(gatewayWith(adapter), { fallback });

    await expect(verifier.distribution('c1', 'the artifact', 'output', 4)).resolves.toHaveLength(4);
    expect(fallback.calls).toBe(1);
  });

  it('degrades instead of overspending when the budget refuses the call (M10)', async () => {
    const adapter = new FakeAdapter(() => '0.5 0.5');
    const fallback = fallbackVerifier(0.5);
    const verifier = modelVerifier(gatewayWith(adapter, new TokenBudget(1)), { fallback });

    const distribution = await verifier.distribution('c1', 'the artifact', 'output', 2);
    expect(distribution).toHaveLength(2);
    expect(fallback.calls).toBe(1);
    expect(adapter.calls).toBe(0); // the budget refused before any provider call
  });
});

describe('modelPlanner', () => {
  it('uses the model plan when it parses', async () => {
    const adapter = new FakeAdapter(() => 'Here you go: ["scope","collect","score"]');
    const plan = await modelPlanner(gatewayWith(adapter))('research invoices');
    expect(plan).toEqual(['scope', 'collect', 'score']);
  });

  it('falls back to the deterministic split', async () => {
    const adapter = new FakeAdapter(() => 'no idea');
    const plan = await modelPlanner(gatewayWith(adapter))('spec -> build -> verify');
    expect(plan).toEqual(splitPlan('spec -> build -> verify'));
  });

  it('caps the plan at maxStages', async () => {
    const adapter = new FakeAdapter(() => '["a","b","c","d"]');
    const plan = await modelPlanner(gatewayWith(adapter), { maxStages: 2 })('goal');
    expect(plan).toEqual(['a', 'b']);
  });
});
