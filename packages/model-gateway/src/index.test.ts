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
  routeKey,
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
    // A deterministic no-op sleep: a fallback over a retryable failure (the `failAnthropic` path)
    // would otherwise back off on a real `setTimeout` and make these routing tests wait ~750ms.
    sleep: (): Promise<void> => Promise.resolve(),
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
      sleep: (): Promise<void> => Promise.resolve(),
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

  it('reuses a fallback completion: it is written and read under the same target key', async () => {
    const urls: string[] = [];
    const transport: Transport = (url) => {
      urls.push(url);
      if (url.includes('anthropic')) {
        return Promise.resolve(jsonResponse(500, { error: { message: 'anthropic unavailable' } }));
      }
      return Promise.resolve(gptOk());
    };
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
      retry: { maxAttempts: 1, baseDelayMs: 0 },
    });
    const request = { tier: 'M' as const, prompt: 'hi', promptVersion: 'p1' };

    expect((await gateway.complete(request)).provider).toBe('openai');
    const second = await gateway.complete(request);
    expect(second.provider).toBe('openai');
    expect(second.cached).toBe(true);
    expect(second.cacheKind).toBe('exact');
    // The answering target is called once: the second call is served from the cache it wrote under
    // that target's key, not re-issued because the read looked only under the primary's.
    expect(urls.filter((url) => url.includes('openai'))).toHaveLength(1);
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

describe('provider idempotency', () => {
  it('forwards a route-scoped idempotency key to the OpenAI-compatible wire', async () => {
    let headers: Record<string, string> | undefined;
    const transport: Transport = (_url, init) => {
      headers = init.headers;
      return Promise.resolve(gptOk());
    };
    const adapter = new OpenAiAdapter({ apiKey: 'k', transport });

    await adapter.complete({
      model: 'gpt-4.1',
      prompt: 'hello',
      maxTokens: 8,
      idempotencyKey: 'fence-1:openai:gpt-4.1',
    });

    expect(headers?.['idempotency-key']).toBe('fence-1:openai:gpt-4.1');
  });

  it('sends no idempotency header when the request carries none', async () => {
    let headers: Record<string, string> | undefined;
    const transport: Transport = (_url, init) => {
      headers = init.headers;
      return Promise.resolve(gptOk());
    };
    const adapter = new OpenAiAdapter({ apiKey: 'k', transport });

    await adapter.complete({ model: 'gpt-4.1', prompt: 'hello', maxTokens: 8 });

    expect(headers).not.toHaveProperty('idempotency-key');
  });
});

describe('Anthropic usage accounting', () => {
  it.each([null, { input_tokens: 10 }, { input_tokens: -1, output_tokens: 2 }])(
    'holds its reservation when a successful response has missing usage: %s', async (usage) => {
      const budget = new TokenBudget(100);
      const ledger = new InMemoryCostLedger();
      const transport: Transport = () => Promise.resolve(jsonResponse(200, {
        content: [{ type: 'text', text: 'hello' }], usage,
      }));
      const gateway = new DefaultModelGateway({
        providers: { anthropic: new AnthropicAdapter({ apiKey: 'k', transport }) },
        routes: { M: [{ provider: 'anthropic', model: 'claude-sonnet-4-5' }] },
        budget, ledger,
      });
      await expect(gateway.complete({ tier: 'M', prompt: 'hold', maxTokens: 16 })).rejects.toThrow(/missing.*usage/);
      expect(budget.reservedTokens).toBe(17);
      expect(ledger.entries).toEqual([]);
      expect(ledger.unknownUsage).toHaveLength(1);
    },
  );

  it('accepts explicitly reported zero counts', async () => {
    const transport: Transport = () => Promise.resolve(jsonResponse(200, {
      content: [{ type: 'text', text: 'hello' }], usage: { input_tokens: 0, output_tokens: 0 },
    }));
    const adapter = new AnthropicAdapter({ apiKey: 'k', transport });
    await expect(adapter.complete({ model: 'fixture', prompt: 'hi' })).resolves.toMatchObject({
      tokensIn: 0, tokensOut: 0,
    });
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

  it('fails closed on a malformed embedding instead of silently dropping components', async () => {
    const transport: Transport = () =>
      Promise.resolve(jsonResponse(200, { data: [{ embedding: [0.1, 'nope', 0.3] }] }));
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: {},
    });

    await expect(gateway.embed('hello')).rejects.toThrow(/malformed embedding/);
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

describe('per-route cost cap (Phase L1)', () => {
  const PRICING = [
    { provider: 'anthropic' as const, model: 'claude-sonnet-4-5', inputPerMillion: 3, outputPerMillion: 15 },
    { provider: 'openai' as const, model: 'gpt-4.1', inputPerMillion: 2, outputPerMillion: 8 },
    { provider: 'openai' as const, model: 'gpt-4.1-mini', inputPerMillion: 0.4, outputPerMillion: 1.6 },
  ];
  const CLAUDE = routeKey('anthropic', 'claude-sonnet-4-5');
  const GPT = routeKey('openai', 'gpt-4.1');
  const MINI = routeKey('openai', 'gpt-4.1-mini');

  it('refuses a reservation that would cross the cap, per route', () => {
    const caps = new ProviderCostCaps({ [CLAUDE]: 0.01 });
    caps.reserve(CLAUDE, 0.005);
    expect(() => caps.reserve(CLAUDE, 0.006)).toThrow(/cost cap exceeded for 'anthropic\|claude-sonnet-4-5'/);
    // A different route has its own accounting and its own headroom.
    caps.reserve(GPT, 5);
    expect(caps.spentUsd(CLAUDE)).toBe(0);
  });

  it('keeps two models on one provider apart: separate caps, separate totals', () => {
    const caps = new ProviderCostCaps({ [GPT]: 0.01, [MINI]: 0.02 });
    caps.reserve(GPT, 0.006);
    caps.release(GPT, 0.006);
    caps.reconcile(GPT, 0.006);
    caps.reserve(MINI, 0.015);
    caps.release(MINI, 0.015);
    caps.reconcile(MINI, 0.004);

    expect(caps.spentUsd(GPT)).toBeCloseTo(0.006, 10);
    expect(caps.spentUsd(MINI)).toBeCloseTo(0.004, 10);
    // The GPT route is now at 0.006 of its 0.01; MINI's spend does not consume that headroom.
    expect(() => caps.reserve(GPT, 0.005)).toThrow(/cost cap exceeded/);
    caps.reserve(MINI, 0.015);
  });

  it('stops a runaway on one route at its own cap and leaves the other route alone', async () => {
    const { transport, calls } = makeTransport();
    const caps = new ProviderCostCaps({ [GPT]: 0.001 });
    const ledger = new InMemoryCostLedger();
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: {
        M: [{ provider: 'openai', model: 'gpt-4.1' }],
        L: [{ provider: 'openai', model: 'gpt-4.1-mini' }],
      },
      providerCaps: caps,
      ledger,
      pricing: PRICING,
    });

    // The run on the capped route is stopped before it reaches the provider.
    await expect(gateway.complete({ tier: 'M', prompt: 'hi', maxTokens: 1000 })).rejects.toBeInstanceOf(
      AllProvidersFailedError,
    );
    expect(calls).toHaveLength(0);
    expect(caps.spentUsd(GPT)).toBe(0);

    // The other model behind the same provider still has its own, untouched headroom.
    const ok = await gateway.complete({ tier: 'L', prompt: 'hi', maxTokens: 1000 });
    expect(ok.model).toBe('gpt-4.1-mini');
    expect(calls).toHaveLength(1);
    expect(caps.spentUsd(MINI)).toBeGreaterThan(0);
    expect(caps.spentUsd(GPT)).toBe(0);
  });

  it('requires the exact model price for a cost estimate', () => {
    const price = boundingPrice(PRICING, 'anthropic', 'claude-opus-5-unknown');
    expect(price).toBeUndefined();
    expect(boundingPrice(PRICING, 'google', 'gemini')).toBeUndefined();
    expect(boundingPrice(PRICING, 'anthropic', 'claude-sonnet-4-5')?.model).toBe('claude-sonnet-4-5');
  });

  it('includes the cached input rate when estimating the highest configured token rate', () => {
    expect(upperBoundCost({ provider: 'openai', model: 'fixture', inputPerMillion: 1,
      outputPerMillion: 2, cachedInputPerMillion: 9 }, 1_000_000)).toBe(9);
  });

  it('blocks a call before it reaches a provider whose cap it would cross', async () => {
    const { transport, calls } = makeTransport();
    const gateway = new DefaultModelGateway({
      providers: { anthropic: new AnthropicAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'anthropic', model: 'claude-sonnet-4-5' }] },
      providerCaps: new ProviderCostCaps({ [CLAUDE]: 0.005 }),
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
      // Only the first route is capped, and its cap is below one reservation.
      providerCaps: new ProviderCostCaps({ [CLAUDE]: 0.005 }),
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
      providerCaps: new ProviderCostCaps({ [CLAUDE]: 1 }),
      pricing: [{ provider: 'openai', model: 'gpt-4.1', inputPerMillion: 2, outputPerMillion: 8 }],
    });

    await expect(gateway.complete({ tier: 'M', prompt: 'hi' })).rejects.toThrow(/no pricing for provider/);
    expect(calls).toHaveLength(0);
  });

  it('refuses an unpriced model even when a different model from the same provider has a price', async () => {
    const { transport, calls } = makeTransport();
    const unknownRoute = routeKey('openai', 'unknown-expensive-model');
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'unknown-expensive-model' }] },
      providerCaps: new ProviderCostCaps({ [unknownRoute]: 1 }),
      pricing: PRICING,
    });
    await expect(gateway.complete({ tier: 'M', prompt: 'hi' })).rejects.toThrow(/no pricing/);
    expect(calls).toHaveLength(0);
    expect(gateway.headroom({ tier: 'M', prompt: 'hi' })?.worstCaseUsd).toBe(Number.POSITIVE_INFINITY);
  });

  it('states what a route has left after its spend and its reservations, and nothing for an uncapped one', () => {
    const caps = new ProviderCostCaps({ [GPT]: 0.01 });
    caps.reserve(GPT, 0.003);
    caps.reconcile(GPT, 0.002);
    expect(caps.remainingUsd(GPT)).toBeCloseTo(0.005, 10);
    expect(caps.remainingUsd(MINI)).toBeNull();
    caps.reserve(GPT, 0.005);
    expect(caps.remainingUsd(GPT)).toBe(0);
  });

  it('states a call’s worst case as it reserves it, so a caller can ask before the refusal', async () => {
    const { transport, calls } = makeTransport();
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: {
        M: [{ provider: 'openai', model: 'gpt-4.1' }],
        L: [{ provider: 'openai', model: 'gpt-4.1-mini' }],
      },
      providerCaps: new ProviderCostCaps({ [GPT]: 0.05 }),
      pricing: PRICING,
    });
    const request = { tier: 'M' as const, prompt: 'x'.repeat(400), maxTokens: 1000 };
    // 100 prompt tokens and 1,000 output tokens, at gpt-4.1's higher rate.
    expect(gateway.headroom(request)).toEqual({ worstCaseUsd: (1100 / 1_000_000) * 8, remainingUsd: 0.05 });
    // An uncapped route states nothing.
    expect(gateway.headroom({ ...request, tier: 'L' })).toBeUndefined();
    // A call whose worst case does not fit is exactly the call the cap refuses.
    const tooBig = { ...request, maxTokens: 10_000 };
    expect(gateway.headroom(tooBig)?.worstCaseUsd).toBeGreaterThan(0.05);
    await expect(gateway.complete(tooBig)).rejects.toBeInstanceOf(AllProvidersFailedError);
    expect(calls).toHaveLength(0);
  });
});

describe('reasoning tokens (Phase L1)', () => {
  const PRICING = [
    { provider: 'openai' as const, model: 'gpt-4.1', inputPerMillion: 2, outputPerMillion: 8 },
  ];

  it('counts reasoning tokens as output tokens in the result, the ledger and the budget', async () => {
    const transport: Transport = () =>
      Promise.resolve(
        jsonResponse(200, {
          choices: [{ message: { content: 'hello' } }],
          usage: {
            prompt_tokens: 100,
            completion_tokens: 10,
            completion_tokens_details: { reasoning_tokens: 40 },
          },
        }),
      );
    const ledger = new InMemoryCostLedger();
    const budget = new TokenBudget(1_000_000);
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
      ledger,
      budget,
      pricing: PRICING,
    });

    const result = await gateway.complete({ tier: 'M', prompt: 'hi' });

    expect(result.tokensOut).toBe(50);
    // 100/1e6 * 2 + 50/1e6 * 8 = 0.0002 + 0.0004
    expect(result.costUsd).toBeCloseTo(0.0006, 10);
    expect(ledger.entries[0]?.tokensOut).toBe(50);
    expect(ledger.totalUsd()).toBeCloseTo(0.0006, 10);
    // The budget sees them too: a budget blind to reasoning under-counts every call.
    expect(budget.spentTokens).toBe(150);
    expect(budget.reservedTokens).toBe(0);
    // And they are visible on their own, instead of only folded into `tokensOut`.
    expect(result.reasoningTokens).toBe(40);
    expect(ledger.entries[0]?.reasoningTokens).toBe(40);
  });

  it('never bills reasoning twice when it is a share of completion_tokens (the measured wire)', async () => {
    // Measured 2026-10-17: completion 683 = reasoning 606 + a 60-word answer.
    const transport: Transport = () =>
      Promise.resolve(
        jsonResponse(200, {
          choices: [{ message: { content: 'sixty words' } }],
          usage: {
            prompt_tokens: 100,
            completion_tokens: 683,
            completion_tokens_details: { reasoning_tokens: 606 },
          },
        }),
      );
    const ledger = new InMemoryCostLedger();
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
      ledger,
      pricing: PRICING,
    });

    const result = await gateway.complete({ tier: 'M', prompt: 'hi' });

    expect(result.tokensOut).toBe(683);
    expect(result.reasoningTokens).toBe(606);
    expect(result.costUsd).toBeCloseTo((100 / 1e6) * 2 + (683 / 1e6) * 8, 10);
  });

  it('prices prompt tokens the provider served from its cache at the cached rate', async () => {
    const transport: Transport = () =>
      Promise.resolve(
        jsonResponse(200, {
          choices: [{ message: { content: 'ok' } }],
          usage: {
            prompt_tokens: 2443,
            completion_tokens: 100,
            prompt_tokens_details: { cached_tokens: 2432 },
          },
        }),
      );
    const ledger = new InMemoryCostLedger();
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'deepseek' }] },
      ledger,
      pricing: [
        {
          provider: 'openai',
          model: 'deepseek',
          inputPerMillion: 0.15,
          outputPerMillion: 0.6,
          cachedInputPerMillion: 0.003,
        },
      ],
    });

    const result = await gateway.complete({ tier: 'M', prompt: 'hi' });

    expect(result.cachedTokensIn).toBe(2432);
    expect(ledger.entries[0]?.cachedTokensIn).toBe(2432);
    // 11 uncached at 0.15, 2432 cached at 0.003, 100 out at 0.6 (per million)
    expect(result.costUsd).toBeCloseTo((11 * 0.15 + 2432 * 0.003 + 100 * 0.6) / 1e6, 12);
  });

  it('records no reasoning breakdown as null rather than a zero', async () => {
    const transport: Transport = () =>
      Promise.resolve(
        jsonResponse(200, {
          choices: [{ message: { content: 'hello' } }],
          usage: { prompt_tokens: 100, completion_tokens: 10 },
        }),
      );
    const ledger = new InMemoryCostLedger();
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
      ledger,
      pricing: PRICING,
    });

    const result = await gateway.complete({ tier: 'M', prompt: 'hi' });

    expect(result.tokensOut).toBe(10);
    expect(result.reasoningTokens).toBeNull();
    expect(ledger.entries[0]?.reasoningTokens).toBeNull();
  });

  it('accepts null usage detail objects without losing the response or its token accounting', async () => {
    const transport: Transport = () => Promise.resolve(jsonResponse(200, {
      choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: 100, completion_tokens: 10,
        completion_tokens_details: null, prompt_tokens_details: null,
      },
    }));
    const ledger = new InMemoryCostLedger();
    const budget = new TokenBudget(1_000_000);
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
      ledger, budget, pricing: PRICING,
    });

    const result = await gateway.complete({ tier: 'M', prompt: 'hi' });
    expect(result).toMatchObject({ text: 'hello', tokensIn: 100, tokensOut: 10, reasoningTokens: null });
    expect(ledger.entries[0]).toMatchObject({ tokensIn: 100, tokensOut: 10, reasoningTokens: null });
    expect(budget.spentTokens).toBe(110);
    expect(result.costUsd).toBeCloseTo((100 * 2 + 10 * 8) / 1e6, 12);
  });

  it.each([{}, { reasoning_tokens: null }])('does not invent a reasoning count from %j', async (details) => {
    const transport: Transport = () => Promise.resolve(jsonResponse(200, {
      choices: [{ message: { content: 'ok' } }],
      usage: { prompt_tokens: 3, completion_tokens: 2, completion_tokens_details: details },
    }));
    const result = await new OpenAiAdapter({ apiKey: 'k', transport }).complete({ model: 'fixture', prompt: 'hi' });
    expect(result).toMatchObject({ tokensIn: 3, tokensOut: 2, reasoningTokens: null });
  });

  it('preserves an explicitly reported zero reasoning count', async () => {
    const transport: Transport = () => Promise.resolve(jsonResponse(200, {
      choices: [{ message: { content: 'ok' } }],
      usage: { prompt_tokens: 3, completion_tokens: 2, completion_tokens_details: { reasoning_tokens: 0 } },
    }));
    const result = await new OpenAiAdapter({ apiKey: 'k', transport }).complete({ model: 'fixture', prompt: 'hi' });
    expect(result.reasoningTokens).toBe(0);
  });

  it('accounts for reported usage on an error with null details', async () => {
    const transport: Transport = () => Promise.resolve(jsonResponse(400, {
      error: { message: 'provider refused the request' },
      usage: { prompt_tokens: 100, completion_tokens: 10, completion_tokens_details: null },
    }));
    const ledger = new InMemoryCostLedger();
    const budget = new TokenBudget(1_000_000);
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
      ledger, budget, pricing: PRICING,
    });
    await expect(gateway.complete({ tier: 'M', prompt: 'hi' })).rejects.toThrow(/provider refused/);
    expect(ledger.entries[0]).toMatchObject({ outcome: 'failed', tokensIn: 100, tokensOut: 10, reasoningTokens: null });
    expect(budget.spentTokens).toBe(110);
  });
});

describe('429/5xx retry with backoff (Phase L1)', () => {
  const PRICING = [
    { provider: 'openai' as const, model: 'gpt-4.1', inputPerMillion: 2, outputPerMillion: 8 },
  ];
  const GPT = routeKey('openai', 'gpt-4.1');
  const ok = (promptTokens: number, completionTokens: number): HttpResponse =>
    jsonResponse(200, {
      choices: [{ message: { content: 'hello' } }],
      usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens },
    });

  function background(): { sleeps: number[]; sleep: (ms: number) => Promise<void> } {
    const sleeps: number[] = [];
    return { sleeps, sleep: (ms: number): Promise<void> => {
      sleeps.push(ms);
      return Promise.resolve();
    } };
  }

  it('holds budget when a provider attempt fails after sending without reported usage', async () => {
    let calls = 0;
    const transport: Transport = () => { calls++; return Promise.reject(new Error('connection lost after send')); };
    const request = { tier: 'M' as const, prompt: 'hold', maxTokens: 16 };
    const estimate = estimateTokens(request);
    const budget = new TokenBudget(estimate);
    const caps = new ProviderCostCaps({ [GPT]: upperBoundCost(PRICING[0]!, estimate) });
    const ledger = new InMemoryCostLedger();
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
      budget, providerCaps: caps, ledger, pricing: PRICING,
    });
    await expect(gateway.complete(request)).rejects.toThrow(/connection lost after send.*usage unknown/);
    expect({ calls, reservedTokens: budget.reservedTokens, spentTokens: budget.spentTokens,
      remainingUsd: caps.remainingUsd(GPT), spentUsd: caps.spentUsd(GPT), entries: ledger.entries.length })
      .toEqual({ calls: 1, reservedTokens: estimate, spentTokens: 0, remainingUsd: 0, spentUsd: 0, entries: 0 });
    expect(ledger.unknownUsage).toMatchObject([{ provider: 'openai', model: 'gpt-4.1', estimatedTokens: estimate }]);
    await expect(gateway.complete(request)).rejects.toThrow(/token budget exceeded/);
    expect(calls).toBe(1);
  });

  it('aborts before a retry when the per-attempt guard refuses', async () => {
    let calls = 0;
    let checks = 0;
    const budget = new TokenBudget(100);
    const ledger = new InMemoryCostLedger();
    const transport: Transport = () => {
      calls++;
      return Promise.resolve(jsonResponse(500, { error: { message: 'fixture failure' } }));
    };
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
      budget, ledger, retry: { maxAttempts: 2, baseDelayMs: 0 },
    });
    await expect(gateway.complete({ tier: 'M', prompt: 'hold', maxTokens: 16,
      beforeProviderAttempt: () => { checks++; return checks === 2 ? Promise.reject(new Error('fixture guard denied')) : Promise.resolve(); } }))
      .rejects.toThrow(/fixture guard denied/);
    expect({ calls, checks, held: budget.reservedTokens, unknown: ledger.unknownUsage.length })
      .toEqual({ calls: 1, checks: 2, held: 17, unknown: 1 });
    expect(ledger.entries).toEqual([]);
  });

  it('checks a fallback target before calling it and aborts on refusal', async () => {
    let calls = 0;
    const seen: string[] = [];
    const transport: Transport = () => { calls++; return Promise.resolve(jsonResponse(400, { error: { message: 'bad' } })); };
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'first' }, { provider: 'openai', model: 'second' }] },
      retry: { maxAttempts: 1, baseDelayMs: 0 },
    });
    await expect(gateway.complete({ tier: 'M', prompt: 'fallback', beforeProviderAttempt: (target) => {
      seen.push(`${target.provider}/${target.model}`);
      if (target.model === 'second') throw new Error('fixture fallback denied');
    } })).rejects.toThrow(/fixture fallback denied/);
    expect(calls).toBe(1);
    expect(seen).toEqual(['openai/first', 'openai/second']);
  });

  it.each([null, { prompt_tokens: 12 }, { prompt_tokens: -1, completion_tokens: 2 },
    { prompt_tokens: 1, completion_tokens: 1.5 }])('holds budget when a successful response has missing usage: %s', async (usage) => {
    const request = { tier: 'M' as const, prompt: 'hold', maxTokens: 16 };
    const estimate = estimateTokens(request);
    const budget = new TokenBudget(estimate);
    const caps = new ProviderCostCaps({ [GPT]: upperBoundCost(PRICING[0]!, estimate) });
    const ledger = new InMemoryCostLedger();
    const transport: Transport = () => Promise.resolve(jsonResponse(200, {
      choices: [{ message: { content: 'hello' } }], usage,
    }));
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
      budget, providerCaps: caps, ledger, pricing: PRICING,
    });
    await expect(gateway.complete(request)).rejects.toThrow(/missing.*usage/);
    expect(budget.reservedTokens).toBe(estimate);
    expect(caps.remainingUsd(GPT)).toBe(0);
    expect(ledger.entries).toEqual([]);
    expect(ledger.unknownUsage).toHaveLength(1);
  });

  it('accepts explicitly reported zero usage', async () => {
    const transport: Transport = () => Promise.resolve(jsonResponse(200, {
      choices: [{ message: { content: 'hello' } }],
      usage: { prompt_tokens: 0, completion_tokens: 0 },
    }));
    const adapter = new OpenAiAdapter({ apiKey: 'k', transport });
    await expect(adapter.complete({ model: 'fixture', prompt: 'hi' })).resolves.toMatchObject({
      tokensIn: 0, tokensOut: 0,
    });
  });

  it('releases the token reservation when the cost cap refuses before invoking the provider', async () => {
    let calls = 0;
    const transport: Transport = () => { calls++; return Promise.reject(new Error('unexpected call')); };
    const budget = new TokenBudget(100);
    const caps = new ProviderCostCaps({ [GPT]: 0 });
    const ledger = new InMemoryCostLedger();
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
      budget, providerCaps: caps, ledger, pricing: PRICING,
    });
    await expect(gateway.complete({ tier: 'M', prompt: 'hold', maxTokens: 16 })).rejects.toThrow(/cost cap exceeded/);
    expect({ calls, reserved: budget.reservedTokens, unknown: ledger.unknownUsage.length })
      .toEqual({ calls: 0, reserved: 0, unknown: 0 });
  });

  it('retains an unknown attempt separately when a later fallback succeeds', async () => {
    const fallback = routeKey('openai', 'gpt-4.1-mini');
    const transport: Transport = (_url, init) => {
      const body = JSON.parse(init.body ?? '{}') as { model?: string };
      return body.model === 'gpt-4.1'
        ? Promise.reject(new Error('connection lost after send'))
        : Promise.resolve(ok(10, 5));
    };
    const budget = new TokenBudget(100);
    const caps = new ProviderCostCaps({ [GPT]: 1, [fallback]: 1 });
    const ledger = new InMemoryCostLedger();
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }, { provider: 'openai', model: 'gpt-4.1-mini' }] },
      budget, providerCaps: caps, ledger,
      pricing: [...PRICING, { provider: 'openai', model: 'gpt-4.1-mini', inputPerMillion: 2, outputPerMillion: 8 }],
    });
    const result = await gateway.complete({ tier: 'M', prompt: 'hold', maxTokens: 16 });
    expect(result.model).toBe('gpt-4.1-mini');
    expect(budget.reservedTokens).toBe(17);
    expect(budget.spentTokens).toBe(15);
    expect(caps.remainingUsd(GPT)).toBeLessThan(1);
    expect(caps.spentUsd(GPT)).toBe(0);
    expect(ledger.unknownUsage).toMatchObject([{ provider: 'openai', model: 'gpt-4.1' }]);
    expect(ledger.entries).toHaveLength(1);
    expect(ledger.entries[0]).toMatchObject({ model: 'gpt-4.1-mini', outcome: 'succeeded' });
  });

  it('retries a 429, charges both attempts, and records both in the ledger and the cap', async () => {
    const { sleeps, sleep } = background();
    const calls: number[] = [];
    const transport: Transport = () => {
      calls.push(1);
      return Promise.resolve(
        calls.length === 1
          ? jsonResponse(429, {
              error: { message: 'rate limited' },
              usage: { prompt_tokens: 20, completion_tokens: 2 },
            })
          : ok(100, 10),
      );
    };
    const ledger = new InMemoryCostLedger();
    const caps = new ProviderCostCaps({ [GPT]: 1 });
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
      ledger,
      providerCaps: caps,
      pricing: PRICING,
      retry: { maxAttempts: 3, baseDelayMs: 100 },
      sleep,
    });

    const result = await gateway.complete({ tier: 'M', prompt: 'hi' });
    expect(result.tokensOut).toBe(10);
    expect(calls).toHaveLength(2);
    // Exponential backoff, once, and only inside the bounded retry policy.
    expect(sleeps).toEqual([100]);

    // Both attempts are recorded: the failed one is a spend record, never a free retry.
    expect(ledger.entries).toHaveLength(2);
    expect(ledger.entries[0]?.outcome).toBe('failed');
    expect(ledger.entries[0]?.tokensIn).toBe(20);
    expect(ledger.entries[1]?.outcome).toBe('succeeded');
    const expected = (20 / 1e6) * 2 + (2 / 1e6) * 8 + (100 / 1e6) * 2 + (10 / 1e6) * 8;
    expect(ledger.totalUsd()).toBeCloseTo(expected, 10);
    expect(caps.spentUsd(GPT)).toBeCloseTo(expected, 10);
    // Neither reservation leaked: a settled attempt leaves no headroom consumed but its real cost.
    expect(caps.spentUsd(GPT)).toBeLessThan(1);
  });

  it('throws once the retries are exhausted, and the attempts stay bounded', async () => {
    const { sleeps, sleep } = background();
    let calls = 0;
    const transport: Transport = () => {
      calls += 1;
      return Promise.resolve(jsonResponse(429, { error: { message: 'rate limited' } }));
    };
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
      pricing: PRICING,
      retry: { maxAttempts: 3, baseDelayMs: 100 },
      sleep,
    });

    await expect(gateway.complete({ tier: 'M', prompt: 'hi' })).rejects.toBeInstanceOf(
      AllProvidersFailedError,
    );
    expect(calls).toBe(3);
    expect(sleeps).toEqual([100, 200]);
  });

  it('never retries a malformed body: it is a failed step, not a flake', async () => {
    let calls = 0;
    const transport: Transport = () => {
      calls += 1;
      return Promise.resolve(jsonResponse(200, 'not an object'));
    };
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
      pricing: PRICING,
    });

    await expect(gateway.complete({ tier: 'M', prompt: 'hi' })).rejects.toThrow(/malformed response body/);
    expect(calls).toBe(1);
  });

  it('retries a 5xx as well', async () => {
    const { sleeps, sleep } = background();
    let calls = 0;
    const transport: Transport = () => {
      calls += 1;
      return Promise.resolve(
        calls === 1 ? jsonResponse(503, { error: { message: 'unavailable' } }) : ok(10, 5),
      );
    };
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
      pricing: PRICING,
      retry: { maxAttempts: 2, baseDelayMs: 10 },
      sleep,
    });

    const result = await gateway.complete({ tier: 'M', prompt: 'hi' });
    expect(result.text).toBe('hello');
    expect(calls).toBe(2);
    expect(sleeps).toEqual([10]);
  });

  it('retries a dropped connection, and not a timeout', async () => {
    const { sleeps, sleep } = background();
    let calls = 0;
    const dropping: Transport = () => {
      calls += 1;
      return calls === 1 ? Promise.reject(new TypeError('fetch failed')) : Promise.resolve(ok(10, 5));
    };
    const gateway = (transport: Transport): DefaultModelGateway =>
      new DefaultModelGateway({
        providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
        routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
        pricing: PRICING,
        retry: { maxAttempts: 2, baseDelayMs: 10 },
        sleep,
      });

    const result = await gateway(dropping).complete({ tier: 'M', prompt: 'hi' });
    expect(result.text).toBe('hello');
    expect(calls).toBe(2);
    expect(sleeps).toEqual([10]);

    let timedOut = 0;
    const timingOut: Transport = () => {
      timedOut += 1;
      return Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
    };
    await expect(gateway(timingOut).complete({ tier: 'M', prompt: 'hi' })).rejects.toThrow(/aborted due to timeout/);
    expect(timedOut).toBe(1);
  });

  it('refuses an invalid retry policy at construction', () => {
    expect(
      () =>
        new DefaultModelGateway({
          providers: {},
          routes: {},
          retry: { maxAttempts: 0, baseDelayMs: 10 },
        }),
    ).toThrow(/retry.maxAttempts must be an integer >= 1/);
  });
});

describe('finish_reason and JSON mode (Phase L)', () => {
  const PRICING = [
    { provider: 'openai' as const, model: 'gpt-4.1', inputPerMillion: 2, outputPerMillion: 8 },
  ];

  function gatewayWith(transport: Transport): DefaultModelGateway {
    return new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
      pricing: PRICING,
    });
  }

  it('carries a truncation status out on the result', async () => {
    const transport: Transport = () =>
      Promise.resolve(
        jsonResponse(200, {
          choices: [{ message: { content: '{"a":1}' }, finish_reason: 'length' }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
      );
    const result = await gatewayWith(transport).complete({ tier: 'M', prompt: 'hi' });
    expect(result.finishReason).toBe('length');
  });

  it('reports a provider that omits the status as null, never as truncated', async () => {
    const transport: Transport = () =>
      Promise.resolve(
        jsonResponse(200, {
          choices: [{ message: { content: '{"a":1}' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
      );
    const result = await gatewayWith(transport).complete({ tier: 'M', prompt: 'hi' });
    expect(result.finishReason).toBeNull();
  });

  it('sends response_format when it is opted in, and omits the key entirely otherwise', async () => {
    const bodies: string[] = [];
    const transport: Transport = (_url, init) => {
      bodies.push(init.body ?? '');
      return Promise.resolve(
        jsonResponse(200, {
          choices: [{ message: { content: '{"a":1}' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
      );
    };
    const gateway = gatewayWith(transport);

    await gateway.complete({ tier: 'M', prompt: 'return JSON', responseFormat: { type: 'json_object' } });
    const opted = JSON.parse(bodies[0] ?? '{}') as Record<string, unknown>;
    expect(opted.response_format).toEqual({ type: 'json_object' });

    await gateway.complete({ tier: 'M', prompt: 'a different prompt' });
    const plain = JSON.parse(bodies[1] ?? '{}') as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(plain, 'response_format')).toBe(false);
  });

  it('sends reasoning_effort only when a caller asks for it, and keys the cache on it', async () => {
    const bodies: string[] = [];
    const transport: Transport = (_url, init) => {
      bodies.push(init.body ?? '');
      return Promise.resolve(
        jsonResponse(200, {
          choices: [{ message: { content: '{"a":1}' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
      );
    };
    const gateway = gatewayWith(transport);

    await gateway.complete({ tier: 'M', prompt: 'write the tests', reasoningEffort: 'low' });
    expect((JSON.parse(bodies[0] ?? '{}') as Record<string, unknown>).reasoning_effort).toBe('low');

    // The same prompt without the bound is a different request, not a cache hit on the bounded one.
    await gateway.complete({ tier: 'M', prompt: 'write the tests' });
    expect(bodies).toHaveLength(2);
    const plain = JSON.parse(bodies[1] ?? '{}') as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(plain, 'reasoning_effort')).toBe(false);
  });

  it('sends max_completion_tokens for a reasoning model and max_tokens for a chat model', async () => {
    const bodies: string[] = [];
    const transport: Transport = (_url, init) => {
      bodies.push(init.body ?? '');
      return Promise.resolve(
        jsonResponse(200, {
          choices: [{ message: { content: 'x' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      );
    };
    const chatModel = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
      pricing: PRICING,
    });
    const reasoningModel = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'o3-mini' }] },
      pricing: PRICING,
    });

    await chatModel.complete({ tier: 'M', prompt: 'hi' });
    const chat = JSON.parse(bodies[0] ?? '{}') as Record<string, unknown>;
    expect(chat.max_tokens).toBeDefined();
    expect(Object.prototype.hasOwnProperty.call(chat, 'max_completion_tokens')).toBe(false);

    await reasoningModel.complete({ tier: 'M', prompt: 'hi' });
    const reasoning = JSON.parse(bodies[1] ?? '{}') as Record<string, unknown>;
    expect(reasoning.max_completion_tokens).toBeDefined();
    expect(Object.prototype.hasOwnProperty.call(reasoning, 'max_tokens')).toBe(false);
  });

  it('never serves a JSON-mode reply to the same prompt without it (the format is part of the key)', async () => {
    const urls: string[] = [];
    const transport: Transport = (url) => {
      urls.push(url);
      return Promise.resolve(
        jsonResponse(200, {
          choices: [{ message: { content: '{"a":1}' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
      );
    };
    const gateway = gatewayWith(transport);

    const jsonMode = await gateway.complete({ tier: 'M', prompt: 'hi', responseFormat: { type: 'json_object' } });
    const plain = await gateway.complete({ tier: 'M', prompt: 'hi' });

    expect(jsonMode.cacheKind).toBe('none');
    expect(plain.cacheKind).toBe('none');
    expect(urls).toHaveLength(2);
  });
});

describe('the reservation matches the call (Phase L)', () => {
  const PRICE = { provider: 'openai' as const, model: 'm', inputPerMillion: 2, outputPerMillion: 8 };
  const DEFAULT = 32_768;
  const request = { tier: 'M' as const, prompt: 'hi', promptVersion: 'p1' };
  // ceil('hi'.length / 4) == 1, so the effective estimate is promptTokens + the configured default.
  const effective = estimateTokens({ ...request, maxTokens: DEFAULT });

  const okTransport: Transport = () =>
    Promise.resolve(
      jsonResponse(200, {
        choices: [{ message: { content: 'hello' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
    );

  function gatewayWith(options: {
    defaultMaxTokens: number;
    transport?: Transport;
    budget?: TokenBudget;
    providerCaps?: ProviderCostCaps;
  }): DefaultModelGateway {
    return new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport: options.transport ?? okTransport }) },
      routes: { M: [{ provider: 'openai', model: 'm' }] },
      pricing: [PRICE],
      defaultMaxTokens: options.defaultMaxTokens,
      ...(options.budget === undefined ? {} : { budget: options.budget }),
      ...(options.providerCaps === undefined ? {} : { providerCaps: options.providerCaps }),
    });
  }

  it('refuses a call whose effective reservation the token budget cannot hold', async () => {
    // A budget sized at the OLD, un-defaulted reservation (prompt + the adapter's 1024) is too small
    // for the call that is actually made (prompt + defaultMaxTokens). Before the fix the breaker
    // authorised it and only noticed after the fact; after, it reserves `effective` and refuses.
    const small = new TokenBudget(estimateTokens({ ...request, maxTokens: 1024 }));
    const gateway = gatewayWith({ defaultMaxTokens: DEFAULT, budget: small });
    await expect(gateway.complete(request)).rejects.toThrow(/token budget exceeded/);
  });

  it('reserves exactly the effective request’s estimate, not the adapter’s default', async () => {
    const budget = new TokenBudget(effective);
    let observed: number | undefined;
    const transport: Transport = () => {
      observed = budget.reservedTokens;
      return Promise.resolve(
        jsonResponse(200, {
          choices: [{ message: { content: 'hello' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      );
    };
    const gateway = gatewayWith({ defaultMaxTokens: DEFAULT, budget, transport });

    const result = await gateway.complete(request);

    expect(result.text).toBe('hello');
    expect(observed).toBe(effective);
    expect(observed).not.toBe(estimateTokens({ ...request, maxTokens: 1024 }));
  });

  it('lets the cost cap and the token breaker reserve off the same effective request', async () => {
    const bound = upperBoundCost(PRICE, effective);
    const route = routeKey('openai', 'm');

    const allowed = gatewayWith({
      defaultMaxTokens: DEFAULT,
      budget: new TokenBudget(effective),
      providerCaps: new ProviderCostCaps({ [route]: bound }),
    });
    await expect(allowed.complete(request)).resolves.toMatchObject({ text: 'hello' });

    const aCentShort = gatewayWith({
      defaultMaxTokens: DEFAULT,
      budget: new TokenBudget(effective),
      providerCaps: new ProviderCostCaps({ [route]: bound - 0.01 }),
    });
    await expect(aCentShort.complete(request)).rejects.toThrow(/cost cap exceeded/);
  });

  it('does not hide prompt tokens above one million from token or cost caps', async () => {
    const large = { tier: 'M' as const, prompt: 'x'.repeat(4_000_000), maxTokens: 100 };
    let calls = 0;
    const transport: Transport = (...args) => { calls += 1; return okTransport(...args); };
    const tokens = gatewayWith({ defaultMaxTokens: DEFAULT, transport, budget: new TokenBudget(1_000_000) });
    await expect(tokens.complete(large)).rejects.toThrow(/token budget exceeded/);
    const costs = gatewayWith({ defaultMaxTokens: DEFAULT, transport,
      providerCaps: new ProviderCostCaps({ [routeKey('openai', 'm')]: 8 }) });
    await expect(costs.complete(large)).rejects.toThrow(/cost cap exceeded/);
    const stream = gatewayWith({ defaultMaxTokens: DEFAULT, transport, budget: new TokenBudget(1_000_000) });
    await expect(async () => { for await (const _chunk of stream.stream(large)) { /* consume */ } })
      .rejects.toThrow(/token budget exceeded/);
    expect(calls).toBe(0);
  });

  it('clamps an over-large maxTokens in the request that is sent, matching the reservation', async () => {
    const bodies: string[] = [];
    const transport: Transport = (_url, init) => {
      bodies.push(init.body ?? '');
      return Promise.resolve(
        jsonResponse(200, {
          choices: [{ message: { content: 'hello' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      );
    };
    const gateway = gatewayWith({ defaultMaxTokens: DEFAULT, transport });

    await gateway.complete({ ...request, maxTokens: 5_000_000 });

    const body = JSON.parse(bodies[0] ?? '{}') as Record<string, unknown>;
    // MAX_TOKENS_PER_CALL (1_000_000), not the raw ceiling the caller named.
    expect(body.max_tokens).toBe(1_000_000);
  });
});
