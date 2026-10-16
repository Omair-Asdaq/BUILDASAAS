import { describe, expect, it } from 'vitest';

import {
  AllProvidersFailedError,
  AnthropicAdapter,
  DefaultModelGateway,
  InMemoryCostLedger,
  OpenAiAdapter,
  TokenBudget,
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
});

describe('gateway streaming', () => {
  function gateway(transport: Transport, budget?: TokenBudget) {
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
});
