import { describe, expect, it } from 'vitest';
import {
  AllProvidersFailedError,
  AnthropicAdapter,
  BudgetExceededError,
  CACHE_ATTRIBUTES,
  DefaultModelGateway,
  InMemoryCostLedger,
  OpenAiAdapter,
  ProviderCostCaps,
  TokenBudget,
  boundingPrice,
  estimateTokens,
  upperBoundCost,
} from './index.js';
import type { HttpResponse, Transport } from './index.js';

function jsonResponse(status: number, body: unknown): HttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  };
}

function claudeOk(): HttpResponse {
  return jsonResponse(200, {
    content: [{ type: 'text', text: 'hello from claude' }],
    usage: { input_tokens: 100, output_tokens: 20 },
  });
}

function gptOk(): HttpResponse {
  return jsonResponse(200, {
    choices: [{ message: { content: 'hello from gpt' } }],
    usage: { prompt_tokens: 80, completion_tokens: 10 },
  });
}

/** Records every call and answers by URL; `failAnthropic` forces the fallback path. */
function makeTransport(options: { failAnthropic?: boolean } = {}): {
  transport: Transport;
  calls: string[];
} {
  const calls: string[] = [];
  const transport: Transport = (url) => {
    calls.push(url);
    if (url.includes('anthropic')) {
      return Promise.resolve(
        options.failAnthropic === true
          ? jsonResponse(500, { error: { message: 'anthropic unavailable' } })
          : claudeOk(),
      );
    }
    if (url.includes('openai')) {
      return Promise.resolve(gptOk());
    }
    return Promise.resolve(jsonResponse(404, {}));
  };
  return { transport, calls };
}

function makeGateway(options: { failAnthropic?: boolean } = {}): {
  gateway: DefaultModelGateway;
  ledger: InMemoryCostLedger;
  calls: string[];
} {
  const { transport, calls } = makeTransport(options);
  const ledger = new InMemoryCostLedger();
  const gateway = new DefaultModelGateway({
    providers: {
      anthropic: new AnthropicAdapter({ apiKey: 'sk-ant-super-secret', transport }),
      openai: new OpenAiAdapter({ apiKey: 'sk-openai-super-secret', transport }),
    },
    routes: {
      M: [
        { provider: 'anthropic', model: 'claude-sonnet-4-5' },
        { provider: 'openai', model: 'gpt-4.1' },
      ],
    },
    ledger,
  });
  return { gateway, ledger, calls };
}

describe('model-gateway routing', () => {
  it('routes a tier to its first provider and records cost', async () => {
    const { gateway, ledger } = makeGateway();
    const result = await gateway.complete({ tier: 'M', prompt: 'hi', promptVersion: 'p1' });

    expect(result.provider).toBe('anthropic');
    expect(result.text).toBe('hello from claude');
    expect(result.cached).toBe(false);
    // 100/1e6 * 3 + 20/1e6 * 15 = 0.0003 + 0.0003
    expect(result.costUsd).toBeCloseTo(0.0006, 10);
    expect(ledger.totalUsd()).toBeCloseTo(0.0006, 10);
    expect(ledger.entries).toHaveLength(1);
  });

  it('falls back to the next provider on failure', async () => {
    const { gateway } = makeGateway({ failAnthropic: true });
    const result = await gateway.complete({ tier: 'M', prompt: 'hi' });

    expect(result.provider).toBe('openai');
    expect(result.text).toBe('hello from gpt');
  });

  it('surfaces all attempts when every provider fails', async () => {
    const transport: Transport = () => Promise.resolve(jsonResponse(500, { error: { message: 'down' } }));
    const gateway = new DefaultModelGateway({
      providers: { anthropic: new AnthropicAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'anthropic', model: 'claude-sonnet-4-5' }] },
    });

    await expect(gateway.complete({ tier: 'M', prompt: 'hi' })).rejects.toBeInstanceOf(
      AllProvidersFailedError,
    );
  });
});

describe('model-gateway caching', () => {
  it('serves the second identical request from cache at zero cost', async () => {
    const { gateway, ledger, calls } = makeGateway();
    const request = { tier: 'M' as const, prompt: 'hi', promptVersion: 'p1' };

    const first = await gateway.complete(request);
    const second = await gateway.complete(request);

    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.costUsd).toBe(0);
    expect(calls).toHaveLength(1); // only the first call reached a provider
    expect(ledger.entries).toHaveLength(2);
    expect(ledger.totalUsd()).toBeCloseTo(0.0006, 10);
  });

  it('treats a prompt-version change as a cache miss', async () => {
    const { gateway, calls } = makeGateway();
    await gateway.complete({ tier: 'M', prompt: 'hi', promptVersion: 'p1' });
    await gateway.complete({ tier: 'M', prompt: 'hi', promptVersion: 'p2' });
    expect(calls).toHaveLength(2);
  });
});

describe('model-gateway budget breaker', () => {
  it('blocks a call that would exceed the token ceiling', async () => {
    const { transport, calls } = makeTransport();
    const gateway = new DefaultModelGateway({
      providers: { anthropic: new AnthropicAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'anthropic', model: 'claude-sonnet-4-5' }] },
      budget: new TokenBudget(15),
    });

    const first = await gateway.complete({ tier: 'M', prompt: 'hi', maxTokens: 10 });
    expect(first.text).toBe('hello from claude');

    await expect(
      gateway.complete({ tier: 'M', prompt: 'yo', maxTokens: 10 }),
    ).rejects.toBeInstanceOf(BudgetExceededError);
    expect(calls).toHaveLength(1); // the blocked call never reached the provider
  });
});

describe('model-gateway secret hygiene', () => {
  it('never includes the API key in error messages', async () => {
    const transport: Transport = () =>
      Promise.resolve(jsonResponse(401, { error: { message: 'invalid api key' } }));
    const gateway = new DefaultModelGateway({
      providers: { anthropic: new AnthropicAdapter({ apiKey: 'sk-ant-super-secret', transport }) },
      routes: { M: [{ provider: 'anthropic', model: 'claude-sonnet-4-5' }] },
    });

    await expect(gateway.complete({ tier: 'M', prompt: 'hi' })).rejects.toThrow(
      /invalid api key/,
    );
    await expect(gateway.complete({ tier: 'M', prompt: 'hi' })).rejects.not.toThrow(
      /sk-ant-super-secret/,
    );
  });
});

describe('model-gateway embeddings', () => {
  it('embeds via the first provider that supports it', async () => {
    const transport: Transport = (url) => {
      if (url.includes('/v1/embeddings')) {
        return Promise.resolve(jsonResponse(200, { data: [{ embedding: [0.1, 0.2, 0.3] }] }));
      }
      return Promise.resolve(jsonResponse(404, {}));
    };
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: {},
    });

    await expect(gateway.embed('hello')).resolves.toEqual([0.1, 0.2, 0.3]);
  });
});

describe('model-gateway cache visibility', () => {
  it('reports hit rate and savings and charges the budget exactly once', async () => {
    const { transport, calls } = makeTransport();
    const ledger = new InMemoryCostLedger();
    const request = { tier: 'M' as const, prompt: 'hi', maxTokens: 10, promptVersion: 'p1' };
    const gateway = new DefaultModelGateway({
      providers: { anthropic: new AnthropicAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'anthropic', model: 'claude-sonnet-4-5' }] },
      ledger,
      // A ceiling sized for exactly one reservation proves the hit never reserves.
      budget: new TokenBudget(estimateTokens(request)),
    });

    const first = await gateway.complete(request);
    const second = await gateway.complete(request);

    expect(first.cacheKind).toBe('none');
    expect(second.cacheKind).toBe('exact');
    expect(second.cached).toBe(true);

    const stats = gateway.cacheStats();
    expect(stats.hits).toBe(1);
    expect(stats.misses).toBe(1);
    expect(stats.rate).toBe(0.5);
    expect(stats.savedUsd).toBeCloseTo(0.0006, 10);
    expect(stats.savedTokens).toBe(120);

    // Savings are additive: never folded into spend.
    expect(ledger.totalUsd()).toBeCloseTo(0.0006, 10);
    expect(calls).toHaveLength(1);
  });

  it('never lets a hit cross cache scopes', async () => {
    const { gateway, calls } = makeGateway();
    const base = { tier: 'M' as const, prompt: 'hi', promptVersion: 'p1' };
    await gateway.complete({ ...base, cacheScope: 'project-a' });
    await gateway.complete({ ...base, cacheScope: 'project-b' });
    expect(calls).toHaveLength(2);
  });

  it('annotates the trace span with cache attributes', async () => {
    const { transport } = makeTransport();
    const attributes: Record<string, unknown> = {};
    const span = {
      setAttribute: (key: string, value: unknown): void => {
        attributes[key] = value;
      },
    };
    const gateway = new DefaultModelGateway({
      providers: { anthropic: new AnthropicAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'anthropic', model: 'claude-sonnet-4-5' }] },
      span,
    });
    const request = { tier: 'M' as const, prompt: 'hi', promptVersion: 'p1' };

    await gateway.complete(request); // miss
    expect(attributes[CACHE_ATTRIBUTES.kind]).toBe('none');
    expect(attributes[CACHE_ATTRIBUTES.hit]).toBe(false);

    await gateway.complete(request); // hit
    expect(attributes[CACHE_ATTRIBUTES.kind]).toBe('exact');
    expect(attributes[CACHE_ATTRIBUTES.hit]).toBe(true);
    expect(attributes[CACHE_ATTRIBUTES.savedUsd]).toBeCloseTo(0.0006, 10);
  });
});

describe('per-provider cost cap (Phase 3b)', () => {
  const PRICING = [
    { provider: 'anthropic' as const, model: 'claude-sonnet-4-5', inputPerMillion: 3, outputPerMillion: 15 },
    { provider: 'openai' as const, model: 'gpt-4.1', inputPerMillion: 2, outputPerMillion: 8 },
  ];

  it('refuses a reservation that would cross the cap, per provider', () => {
    const caps = new ProviderCostCaps({ anthropic: 0.01 });
    caps.reserve('anthropic', 0.005);
    expect(() => caps.reserve('anthropic', 0.006)).toThrow(/cost cap exceeded for 'anthropic'/);
    // A different provider has its own accounting and its own headroom.
    caps.reserve('openai', 5);
    expect(caps.spentUsd('anthropic')).toBe(0);
  });

  it('returns a released reservation and records what was spent', () => {
    const caps = new ProviderCostCaps({ anthropic: 0.01 });
    caps.reserve('anthropic', 0.008);
    caps.release('anthropic', 0.008);
    caps.reconcile('anthropic', 0.002);
    caps.reserve('anthropic', 0.007);
    expect(caps.spentUsd('anthropic')).toBeCloseTo(0.002, 10);
  });

  it('bounds an unpriced model by the provider’s most expensive known rate', () => {
    const price = boundingPrice(PRICING, 'anthropic', 'claude-opus-5-unknown');
    expect(price?.model).toBe('claude-sonnet-4-5');
    expect(boundingPrice(PRICING, 'google', 'gemini')).toBeUndefined();
    expect(price === undefined ? null : upperBoundCost(price, 1_000_000)).toBeCloseTo(15, 10);
  });

  it('blocks a call before it reaches a provider whose cap it would cross', async () => {
    const { transport, calls } = makeTransport();
    const gateway = new DefaultModelGateway({
      providers: { anthropic: new AnthropicAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'anthropic', model: 'claude-sonnet-4-5' }] },
      providerCaps: new ProviderCostCaps({ anthropic: 0.005 }),
      pricing: PRICING,
    });

    await expect(
      gateway.complete({ tier: 'M', prompt: 'hi', maxTokens: 1000 }),
    ).rejects.toBeInstanceOf(AllProvidersFailedError);
    expect(calls).toHaveLength(0);
  });

  it('falls back to the next provider when one provider’s cap is exhausted', async () => {
    const { transport } = makeTransport();
    const gateway = new DefaultModelGateway({
      providers: {
        anthropic: new AnthropicAdapter({ apiKey: 'k', transport }),
        openai: new OpenAiAdapter({ apiKey: 'k', transport }),
      },
      routes: {
        M: [
          { provider: 'anthropic', model: 'claude-sonnet-4-5' },
          { provider: 'openai', model: 'gpt-4.1' },
        ],
      },
      // Only the first provider is capped, and its cap is below one reservation.
      providerCaps: new ProviderCostCaps({ anthropic: 0.005 }),
      pricing: PRICING,
    });

    const result = await gateway.complete({ tier: 'M', prompt: 'hi', maxTokens: 1000 });
    expect(result.provider).toBe('openai');
  });

  it('refuses an unpriced provider rather than calling it unbounded', async () => {
    const { transport, calls } = makeTransport();
    const gateway = new DefaultModelGateway({
      providers: { anthropic: new AnthropicAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'anthropic', model: 'claude-sonnet-4-5' }] },
      providerCaps: new ProviderCostCaps({ anthropic: 1 }),
      pricing: [{ provider: 'openai', model: 'gpt-4.1', inputPerMillion: 2, outputPerMillion: 8 }],
    });

    await expect(gateway.complete({ tier: 'M', prompt: 'hi' })).rejects.toThrow(/no pricing for provider/);
    expect(calls).toHaveLength(0);
  });
});
