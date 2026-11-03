import { describe, expect, it } from 'vitest';

import {
  AllProvidersFailedError,
  AnthropicAdapter,
  DefaultModelGateway,
  InMemoryCostLedger,
  OpenAiAdapter,
  ProviderCostCaps,
  TokenBudget,
  routeKey,
} from './index.js';
import type { HttpResponse, Transport } from './index.js';
import { parseSse } from './sse.js';

const encoder = new TextEncoder();

/** A body delivered in the given chunks, which may split anywhere. */
async function* chunks(parts: string[]): AsyncGenerator<Uint8Array> {
  for (const part of parts) {
    await Promise.resolve();
    yield encoder.encode(part);
  }
}

function streamed(parts: string[]): HttpResponse {
  return {
    ok: true,
    status: 200,
    json: () => Promise.reject(new Error('streamed')),
    text: () => Promise.reject(new Error('streamed')),
    body: chunks(parts),
  };
}

function failed(status: number): HttpResponse {
  return {
    ok: false,
    status,
    json: () => Promise.resolve({ error: { message: 'unavailable' } }),
    text: () => Promise.resolve('unavailable'),
  };
}

const ANTHROPIC_EVENTS = [
  'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":12,"output_tokens":1}}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hel"}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_del',
  'ta","delta":{"type":"text_delta","text":"lo"}}\n\n',
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":5}}\n\n',
  'event: message_stop\ndata: {"type":"message_stop"}\n\n',
];

const OPENAI_EVENTS = [
  'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n',
  'data: {"choices":[{"delta":{"content":" there"},"finish_reason":"stop"}]}\n\n',
  'data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":2}}\n\n',
  'data: [DONE]\n\n',
];

async function collect(iterable: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const piece of iterable) {
    out.push(piece);
  }
  return out;
}

describe('parseSse', () => {
  it('joins events split across chunks and ignores comments', async () => {
    const events = [];
    for await (const event of parseSse(
      chunks([': ping\n\nevent: a\nda', 'ta: 1\r\n\r\ndata: 2\n\n']),
    )) {
      events.push(event);
    }
    expect(events).toEqual([{ event: 'a', data: '1' }, { data: '2' }]);
  });

  it('keeps a CRLF split across chunks as one line break', async () => {
    const events = [];
    for await (const event of parseSse(chunks(['data: a\r', '\ndata: b\r\n\r\n']))) {
      events.push(event);
    }
    expect(events).toEqual([{ data: 'a\nb' }]);
  });
});

describe('OpenAI-compatible streaming usage', () => {
  it('accepts null usage detail objects and preserves the final token counts', async () => {
    const wire = [
      'data: {"choices":[{"delta":{"content":"hello"},"finish_reason":"stop"}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":10,"completion_tokens_details":null,"prompt_tokens_details":null}}\n\n',
      'data: [DONE]\n\n',
    ];
    const adapter = new OpenAiAdapter({ apiKey: 'fixture', transport: () => Promise.resolve(streamed(wire)) });
    const events = [];
    for await (const event of adapter.stream({ model: 'fixture', prompt: 'hi' })) events.push(event);
    expect(events).toEqual([
      { type: 'text', text: 'hello' },
      { type: 'done', tokensIn: 100, tokensOut: 10, reasoningTokens: null, finishReason: 'stop' },
    ]);
  });
});

describe('gateway streaming', () => {
  it('refuses an unpriced capped model before sending a streamed request', async () => {
    let calls = 0;
    const model = 'unknown-expensive-model';
    const budget = new TokenBudget(100);
    const ledger = new InMemoryCostLedger();
    const instance = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport: () => {
        calls++; return Promise.resolve(streamed(OPENAI_EVENTS));
      } }) },
      routes: { M: [{ provider: 'openai', model }] },
      budget, ledger, providerCaps: new ProviderCostCaps({ [routeKey('openai', model)]: 1 }),
      pricing: [{ provider: 'openai', model: 'gpt-4.1', inputPerMillion: 2, outputPerMillion: 8 }],
    });
    await expect(collect(instance.stream({ tier: 'M', prompt: 'hold', maxTokens: 16 }))).rejects.toThrow(/no pricing/);
    expect({ calls, reserved: budget.reservedTokens, unknown: ledger.unknownUsage.length })
      .toEqual({ calls: 0, reserved: 0, unknown: 0 });
  });

  it('aborts a stream before a retried provider attempt when the guard refuses', async () => {
    let calls = 0;
    let checks = 0;
    const budget = new TokenBudget(100);
    const ledger = new InMemoryCostLedger();
    const instance = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport: () => { calls++; return Promise.resolve(failed(500)); } }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
      budget, ledger, retry: { maxAttempts: 2, baseDelayMs: 0 },
    });
    await expect(collect(instance.stream({ tier: 'M', prompt: 'hold', maxTokens: 16,
      beforeProviderAttempt: () => { checks++; if (checks === 2) throw new Error('fixture guard denied'); } })))
      .rejects.toThrow(/fixture guard denied/);
    expect({ calls, checks, held: budget.reservedTokens, unknown: ledger.unknownUsage.length })
      .toEqual({ calls: 1, checks: 2, held: 17, unknown: 1 });
  });

  it('holds budget when an Anthropic stream finishes without final output usage', async () => {
    const budget = new TokenBudget(17);
    const ledger = new InMemoryCostLedger();
    const instance = new DefaultModelGateway({
      providers: { anthropic: new AnthropicAdapter({ apiKey: 'k', transport: () => Promise.resolve(streamed([
        'data: {"type":"message_start","message":{"usage":{"input_tokens":12,"output_tokens":0}}}\n\n',
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hello"}}\n\n',
        'data: {"type":"message_stop"}\n\n',
      ])) }) },
      routes: { M: [{ provider: 'anthropic', model: 'claude-sonnet-4-5' }] },
      budget, ledger,
    });
    await expect(collect(instance.stream({ tier: 'M', prompt: 'hold', maxTokens: 16 }))).rejects.toThrow(/missing.*usage/);
    expect(budget.reservedTokens).toBe(17);
    expect(ledger.entries).toEqual([]);
    expect(ledger.unknownUsage).toHaveLength(1);
  });

  it('holds budget when a successful stream has missing usage', async () => {
    const budget = new TokenBudget(17);
    const route = routeKey('openai', 'gpt-4.1');
    const caps = new ProviderCostCaps({ [route]: 17 * 8 / 1_000_000 });
    const ledger = new InMemoryCostLedger();
    const instance = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport: () => Promise.resolve(streamed([
        'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n', 'data: [DONE]\n\n',
      ])) }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
      budget, providerCaps: caps, ledger,
      pricing: [{ provider: 'openai', model: 'gpt-4.1', inputPerMillion: 2, outputPerMillion: 8 }],
    });
    await expect(collect(instance.stream({ tier: 'M', prompt: 'hold', maxTokens: 16 }))).rejects.toThrow(/missing.*usage/);
    expect(budget.reservedTokens).toBe(17);
    expect(caps.remainingUsd(route)).toBe(0);
    expect(ledger.entries).toEqual([]);
    expect(ledger.unknownUsage).toHaveLength(1);
  });

  function gateway(transport: Transport, budget?: TokenBudget, providerCaps?: ProviderCostCaps) {
    const ledger = new InMemoryCostLedger();
    const instance = new DefaultModelGateway({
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
      ledger,
      ...(budget === undefined ? {} : { budget }),
      ...(providerCaps === undefined ? {} : { providerCaps }),
      sleep: () => Promise.resolve(),
    });
    return { gateway: instance, ledger };
  }

  it('holds budget when a stream fails before text but after a provider attempt', async () => {
    let calls = 0;
    const budget = new TokenBudget(17);
    const route = routeKey('openai', 'gpt-4.1');
    const caps = new ProviderCostCaps({ [route]: 17 * 8 / 1_000_000 });
    const ledger = new InMemoryCostLedger();
    const instance = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport: () => {
        calls++;
        return Promise.reject(new Error('connection lost after send'));
      } }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
      budget, providerCaps: caps, ledger,
      pricing: [{ provider: 'openai', model: 'gpt-4.1', inputPerMillion: 2, outputPerMillion: 8 }],
    });
    await expect(collect(instance.stream({ tier: 'M', prompt: 'hold', maxTokens: 16 }))).rejects.toThrow(/connection lost/);
    expect({ calls, reservedTokens: budget.reservedTokens, spentTokens: budget.spentTokens,
      remainingUsd: caps.remainingUsd(route), spentUsd: caps.spentUsd(route), entries: ledger.entries.length })
      .toEqual({ calls: 1, reservedTokens: 17, spentTokens: 0, remainingUsd: 0, spentUsd: 0, entries: 0 });
    expect(ledger.unknownUsage).toMatchObject([{ provider: 'openai', model: 'gpt-4.1', estimatedTokens: 17 }]);
    await expect(collect(instance.stream({ tier: 'M', prompt: 'hold', maxTokens: 16 }))).rejects.toThrow(/token budget exceeded/);
    expect(calls).toBe(1);
  });

  it('releases the stream reservation if the cost cap refuses before the provider call', async () => {
    let calls = 0;
    const budget = new TokenBudget(100);
    const route = routeKey('openai', 'gpt-4.1');
    const caps = new ProviderCostCaps({ [route]: 0 });
    const ledger = new InMemoryCostLedger();
    const instance = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport: () => {
        calls++;
        return Promise.reject(new Error('unexpected call'));
      } }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
      budget, providerCaps: caps, ledger,
      pricing: [{ provider: 'openai', model: 'gpt-4.1', inputPerMillion: 2, outputPerMillion: 8 }],
    });
    await expect(collect(instance.stream({ tier: 'M', prompt: 'hold', maxTokens: 16 }))).rejects.toThrow(/cost cap exceeded/);
    expect({ calls, reserved: budget.reservedTokens, unknown: ledger.unknownUsage.length })
      .toEqual({ calls: 0, reserved: 0, unknown: 0 });
  });

  it('yields Anthropic deltas as they arrive and settles from the final usage', async () => {
    const budget = new TokenBudget(1_000_000);
    const { gateway: g, ledger } = gateway(
      () => Promise.resolve(streamed(ANTHROPIC_EVENTS)),
      budget,
    );

    const pieces = await collect(g.stream({ tier: 'M', prompt: 'hi' }));

    expect(pieces).toEqual(['Hel', 'lo']);
    expect(ledger.entries.at(-1)).toMatchObject({
      provider: 'anthropic',
      tokensIn: 12,
      tokensOut: 5,
    });
    expect(budget.spentTokens).toBe(17);
    expect(budget.reservedTokens).toBe(0);
  });

  it('serves a repeat from the exact cache without calling the provider', async () => {
    let calls = 0;
    const { gateway: g } = gateway(() => {
      calls += 1;
      return Promise.resolve(streamed(ANTHROPIC_EVENTS));
    });
    await collect(g.stream({ tier: 'M', prompt: 'same' }));
    const again = await collect(g.stream({ tier: 'M', prompt: 'same' }));

    expect(again).toEqual(['Hello']);
    expect(calls).toBe(1);
  });

  it('falls through to the next provider when the first fails before any token', async () => {
    const { gateway: g, ledger } = gateway((url) =>
      Promise.resolve(url.includes('anthropic') ? failed(503) : streamed(OPENAI_EVENTS)),
    );

    const pieces = await collect(g.stream({ tier: 'M', prompt: 'hi' }));

    expect(pieces).toEqual(['Hi', ' there']);
    expect(ledger.entries.at(-1)).toMatchObject({ provider: 'openai', tokensIn: 7, tokensOut: 2 });
  });

  it('throws once a partial answer was delivered, rather than splicing another provider on', async () => {
    const broken = [
      ANTHROPIC_EVENTS[0] ?? '',
      ANTHROPIC_EVENTS[1] ?? '',
      'event: error\ndata: {"type":"error","error":{"message":"overloaded"}}\n\n',
    ];
    const { gateway: g } = gateway((url) =>
      Promise.resolve(url.includes('anthropic') ? streamed(broken) : streamed(OPENAI_EVENTS)),
    );

    const seen: string[] = [];
    await expect(
      (async () => {
        for await (const piece of g.stream({ tier: 'M', prompt: 'hi' })) {
          seen.push(piece);
        }
      })(),
    ).rejects.toThrow(/overloaded/);
    expect(seen).toEqual(['Hel']);
  });

  it('holds the reservation without claiming actual usage when the caller stops early', async () => {
    const budget = new TokenBudget(1_000_000);
    const { gateway: g } = gateway(() => Promise.resolve(streamed(ANTHROPIC_EVENTS)), budget);

    for await (const piece of g.stream({ tier: 'M', prompt: 'stop early' })) {
      expect(piece).toBe('Hel');
      break;
    }

    expect(budget.reservedTokens).toBeGreaterThan(0);
    expect(budget.spentTokens).toBe(0);
  });

  it('reports every provider when all fail before streaming', async () => {
    const { gateway: g } = gateway(() => Promise.resolve(failed(400)));
    await expect(collect(g.stream({ tier: 'M', prompt: 'hi' }))).rejects.toBeInstanceOf(
      AllProvidersFailedError,
    );
  });

  it('never caches or completes a stream that was cut off before its end marker', async () => {
    // Even an observed cumulative output count may precede unobserved work after a disconnect.
    const cut = ANTHROPIC_EVENTS.slice(0, 5);
    let calls = 0;
    const { gateway: g, ledger } = gateway((url) => {
      calls += 1;
      return Promise.resolve(url.includes('anthropic') ? streamed(cut) : streamed(OPENAI_EVENTS));
    });

    await expect(collect(g.stream({ tier: 'M', prompt: 'cut' }))).rejects.toThrow(
      /ended before message_stop/,
    );
    expect(ledger.entries).toEqual([]);
    expect(ledger.unknownUsage.at(-1)).toMatchObject({ provider: 'anthropic' });

    // Nothing truncated was cached: the repeat calls a provider again.
    await collect(g.stream({ tier: 'M', prompt: 'cut' })).catch(() => undefined);
    expect(calls).toBe(2);
  });

  it('retries a rate limit before the first token, as complete() does', async () => {
    let anthropicCalls = 0;
    const { gateway: g } = gateway((url) => {
      if (url.includes('anthropic')) {
        anthropicCalls += 1;
        return Promise.resolve(anthropicCalls === 1 ? failed(429) : streamed(ANTHROPIC_EVENTS));
      }
      return Promise.resolve(streamed(OPENAI_EVENTS));
    });

    expect(await collect(g.stream({ tier: 'M', prompt: 'retry' }))).toEqual(['Hel', 'lo']);
    expect(anthropicCalls).toBe(2);
  });

  it('holds the reservation when a stream errors with only initial usage', async () => {
    const budget = new TokenBudget(1_000_000);
    const errored = [
      ANTHROPIC_EVENTS[0] ?? '',
      'event: error\ndata: {"type":"error","error":{"message":"overloaded"}}\n\n',
    ];
    const { gateway: g, ledger } = gateway(
      (url) =>
        Promise.resolve(url.includes('anthropic') ? streamed(errored) : streamed(OPENAI_EVENTS)),
      budget,
    );

    await collect(g.stream({ tier: 'M', prompt: 'charged' }));

    expect(ledger.entries.find((entry) => entry.provider === 'anthropic')).toBeUndefined();
    expect(ledger.unknownUsage).toHaveLength(3);
    expect(ledger.unknownUsage.every((attempt) => attempt.provider === 'anthropic')).toBe(true);
    expect(budget.reservedTokens).toBeGreaterThan(0);
  });

  it('holds route headroom without recording an estimated charge as actual', async () => {
    const route = routeKey('anthropic', 'claude-sonnet-4-5');
    const caps = new ProviderCostCaps({ [route]: 100 });
    const { gateway: g, ledger } = gateway(
      () => Promise.resolve(streamed(ANTHROPIC_EVENTS)),
      undefined,
      caps,
    );

    for await (const piece of g.stream({ tier: 'M', prompt: 'cap' })) {
      expect(piece).toBe('Hel');
      break;
    }

    expect(caps.spentUsd(route)).toBe(0);
    expect(caps.remainingUsd(route)).toBeLessThan(100);
    expect(ledger.entries).toEqual([]);
    expect(ledger.unknownUsage).toHaveLength(1);
  });
});
