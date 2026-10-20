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

describe('gateway streaming', () => {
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

  it('charges and clears the reservation when the caller stops early', async () => {
    const budget = new TokenBudget(1_000_000);
    const { gateway: g } = gateway(() => Promise.resolve(streamed(ANTHROPIC_EVENTS)), budget);

    for await (const piece of g.stream({ tier: 'M', prompt: 'stop early' })) {
      expect(piece).toBe('Hel');
      break;
    }

    expect(budget.reservedTokens).toBe(0);
    // A stopped stream still cost tokens: it is charged, not released for free.
    expect(budget.spentTokens).toBeGreaterThan(0);
  });

  it('reports every provider when all fail before streaming', async () => {
    const { gateway: g } = gateway(() => Promise.resolve(failed(400)));
    await expect(collect(g.stream({ tier: 'M', prompt: 'hi' }))).rejects.toBeInstanceOf(
      AllProvidersFailedError,
    );
  });

  it('never caches or completes a stream that was cut off before its end marker', async () => {
    const cut = ANTHROPIC_EVENTS.slice(0, 4);
    let calls = 0;
    const { gateway: g, ledger } = gateway((url) => {
      calls += 1;
      return Promise.resolve(url.includes('anthropic') ? streamed(cut) : streamed(OPENAI_EVENTS));
    });

    await expect(collect(g.stream({ tier: 'M', prompt: 'cut' }))).rejects.toThrow(
      /ended before message_stop/,
    );
    expect(ledger.entries.at(-1)).toMatchObject({ provider: 'anthropic', outcome: 'failed' });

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

  it('charges a provider error that reported usage before any token', async () => {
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

    expect(ledger.entries.find((entry) => entry.provider === 'anthropic')).toMatchObject({
      outcome: 'failed',
      tokensIn: 12,
    });
    expect(budget.reservedTokens).toBe(0);
  });

  it('settles the route cost cap when the caller stops early', async () => {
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

    expect(caps.spentUsd(route)).toBeGreaterThan(0);
    expect(ledger.entries.at(-1)).toMatchObject({ provider: 'anthropic', outcome: 'failed' });
  });
});

describe('a route that streams its completions', () => {
  function gatewayFor(transport: Transport, stream: boolean) {
    const ledger = new InMemoryCostLedger();
    const instance = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: {
        M: [{ provider: 'openai', model: 'gpt-4.1', ...(stream ? { stream: true } : {}) }],
      },
      ledger,
      sleep: () => Promise.resolve(),
    });
    return { gateway: instance, ledger };
  }

  function answered(body: unknown): HttpResponse {
    return {
      ok: true,
      status: 200,
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(JSON.stringify(body)),
    };
  }

  it('reads complete() from the stream and returns the whole answer, its finish reason and its usage', async () => {
    const bodies: string[] = [];
    const { gateway: g, ledger } = gatewayFor((_url, init) => {
      bodies.push(init.body ?? '');
      return Promise.resolve(streamed(OPENAI_EVENTS));
    }, true);
    const result = await g.complete({ tier: 'M', prompt: 'hello' });
    expect(result).toMatchObject({
      text: 'Hi there',
      finishReason: 'stop',
      tokensIn: 7,
      tokensOut: 2,
      cached: false,
    });
    expect(JSON.parse(bodies[0] ?? '{}')).toMatchObject({
      stream: true,
      stream_options: { include_usage: true },
    });
    expect(ledger.entries.at(-1)).toMatchObject({
      outcome: 'succeeded',
      tokensIn: 7,
      tokensOut: 2,
    });
  });

  it('leaves a route that does not ask to stream as it was: one non-streamed request', async () => {
    const bodies: string[] = [];
    const { gateway: g } = gatewayFor((_url, init) => {
      bodies.push(init.body ?? '');
      return Promise.resolve(
        answered({
          choices: [{ message: { content: 'Hi there' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 7, completion_tokens: 2 },
        }),
      );
    }, false);
    expect((await g.complete({ tier: 'M', prompt: 'hello' })).text).toBe('Hi there');
    expect((JSON.parse(bodies[0] ?? '{}') as { stream?: unknown }).stream).toBeUndefined();
  });

  it('refuses a streamed reply that reports no usage, rather than letting it pass uncounted', async () => {
    const { gateway: g } = gatewayFor(
      () =>
        Promise.resolve(
          streamed([
            'data: {"choices":[{"delta":{"content":"Hi"},"finish_reason":"stop"}]}\n\n',
            'data: [DONE]\n\n',
          ]),
        ),
      true,
    );
    await expect(g.complete({ tier: 'M', prompt: 'hello' })).rejects.toThrow(/reported no usage/);
  });
});
