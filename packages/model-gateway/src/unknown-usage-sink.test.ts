import { describe, expect, it, vi } from 'vitest';

import { ProviderCostCaps } from './budget.js';
import { AllProvidersFailedError, ProviderError } from './errors.js';
import { DefaultModelGateway } from './gateway.js';
import { InMemoryCostLedger } from './ledger.js';
import { DEFAULT_PRICING } from './pricing.js';
import { routeKey } from './types.js';
import type { UnknownUsageRecord, UnknownUsageSink } from './unknown-usage.js';
import type { ProviderAdapter, ProviderStreamEvent } from './types.js';

const ROUTE = routeKey('openai', 'gpt-4.1');

const PRICING = [
  { provider: 'openai' as const, model: 'gpt-4.1', inputPerMillion: 2, outputPerMillion: 8 },
  ...DEFAULT_PRICING,
];

/** A sink that keeps what it is given, so an assertion can read the record the gateway wrote. */
function collectingSink(): { sink: UnknownUsageSink; records: UnknownUsageRecord[] } {
  const records: UnknownUsageRecord[] = [];
  return {
    records,
    sink: {
      record: (attempt) => {
        records.push(attempt);
      },
    },
  };
}

function adapter(overrides: Partial<ProviderAdapter>): ProviderAdapter {
  return {
    id: 'openai',
    complete: () => Promise.resolve({ text: 'unused', tokensIn: 1, tokensOut: 1, reasoningTokens: null, finishReason: null }),
    embed: () => Promise.resolve([]),
    ...overrides,
  };
}

function gatewayWith(
  provider: ProviderAdapter,
  options: { sink?: UnknownUsageSink; ledger?: InMemoryCostLedger; caps?: ProviderCostCaps } = {},
): DefaultModelGateway {
  return new DefaultModelGateway({
    providers: { openai: provider },
    routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
    // One attempt: these tests are about what is recorded, not about retry timing.
    retry: { maxAttempts: 1, baseDelayMs: 0 },
    pricing: PRICING,
    ...(options.ledger === undefined ? {} : { ledger: options.ledger }),
    ...(options.caps === undefined ? {} : { providerCaps: options.caps }),
    ...(options.sink === undefined ? {} : { unknownUsageSink: options.sink }),
  });
}

describe('unknown-usage sink: one record per invoked attempt with unknown usage', () => {
  it('records a failed attempt that never reported usage, with its route, tier and reason', async () => {
    const { sink, records } = collectingSink();
    const ledger = new InMemoryCostLedger();
    // A dropped connection: the request may have been processed, and no usage came back.
    const gateway = gatewayWith(
      adapter({ complete: () => Promise.reject(new TypeError('fetch failed')) }),
      { sink, ledger },
    );

    await expect(gateway.complete({ tier: 'M', prompt: 'hold', maxTokens: 16 })).rejects.toThrow(
      AllProvidersFailedError,
    );

    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      provider: 'openai',
      model: 'gpt-4.1',
      route: ROUTE,
      tier: 'M',
      reason: 'attempt-failed',
      // No per-route cost cap was configured, so there is no cost reservation to report at all.
      estimatedUsd: null,
      promptVersion: null,
    });
    expect(records[0]?.estimatedTokens).toBeGreaterThan(0);
    expect(Number.isNaN(Date.parse(records[0]?.at ?? ''))).toBe(false);
    // The in-memory record is still written, and nothing was charged as a known cost.
    expect(ledger.unknownUsage).toHaveLength(1);
    expect(ledger.entries).toEqual([]);
    expect(ledger.totalUsd()).toBe(0);
  });

  it('distinguishes a response whose usage could not be read from an attempt that got no answer', async () => {
    const { sink, records } = collectingSink();
    const gateway = gatewayWith(
      adapter({
        complete: () =>
          Promise.reject(
            new ProviderError('openai', 200, 'missing or invalid usage in response', null, true),
          ),
      }),
      { sink },
    );

    await expect(gateway.complete({ tier: 'M', prompt: 'hold', maxTokens: 16 })).rejects.toThrow(
      /missing or invalid usage/,
    );
    expect(records.map((record) => record.reason)).toEqual(['usage-not-reported']);
  });

  it('records a caller abort as its own reason, and still refuses the call', async () => {
    const { sink, records } = collectingSink();
    const controller = new AbortController();
    const gateway = gatewayWith(
      adapter({
        complete: () => {
          controller.abort();
          return Promise.reject(new Error('the caller stopped waiting'));
        },
      }),
      { sink },
    );

    await expect(
      gateway.complete({ tier: 'M', prompt: 'hold', maxTokens: 16, signal: controller.signal }),
    ).rejects.toThrow(/the caller stopped waiting/);
    expect(records.map((record) => record.reason)).toEqual(['caller-aborted']);
  });

  it('records a stream that ended without its final usage event', async () => {
    const { sink, records } = collectingSink();
    const gateway = gatewayWith(
      adapter({
        stream: async function* (): AsyncGenerator<ProviderStreamEvent> {
          // An adapter's stream always yields asynchronously; keep the same shape here.
          await Promise.resolve();
          yield { type: 'text', text: 'partial answer' };
          // No `done` event: the answer is incomplete and its usage is unknown.
        },
      }),
      { sink },
    );

    await expect(async () => {
      for await (const _chunk of gateway.stream({ tier: 'M', prompt: 'hold', maxTokens: 16 })) {
        // Consume; the throw comes after the text.
      }
    }).rejects.toThrow(/stream ended without a final event/);
    expect(records.map((record) => record.reason)).toEqual(['stream-terminated']);
  });

  it('records a stream the caller stopped reading partway', async () => {
    const { sink, records } = collectingSink();
    let closed = false;
    const gateway = gatewayWith(
      adapter({
        stream: async function* (): AsyncGenerator<ProviderStreamEvent> {
          try {
            yield { type: 'text', text: 'first chunk' };
            await new Promise(() => {
              // Never resolves: the only way out is the caller closing the stream.
            });
          } finally {
            closed = true;
          }
        },
      }),
      { sink },
    );

    const iterator = gateway.stream({ tier: 'M', prompt: 'hold', maxTokens: 16 })[
      Symbol.asyncIterator
    ]();
    await expect(iterator.next()).resolves.toMatchObject({ value: 'first chunk' });
    await iterator.return?.(undefined);

    expect(closed).toBe(true);
    expect(records.map((record) => record.reason)).toEqual(['stream-terminated']);
  });

  it('does not record anything when the provider was never invoked', async () => {
    const { sink, records } = collectingSink();
    const gateway = gatewayWith(
      adapter({ complete: () => Promise.reject(new TypeError('fetch failed')) }),
      { sink, caps: new ProviderCostCaps({ [ROUTE]: 0 }) },
    );

    await expect(gateway.complete({ tier: 'M', prompt: 'hold', maxTokens: 16 })).rejects.toThrow(
      /cost cap exceeded/,
    );
    expect(records).toEqual([]);
  });
});

describe('unknown-usage sink: an estimate is never presented as a known cost', () => {
  it('passes the reservation as an estimate, keeps it held, and charges nothing to the route', async () => {
    const { sink, records } = collectingSink();
    const ledger = new InMemoryCostLedger();
    const caps = new ProviderCostCaps({ [ROUTE]: 1 });
    const gateway = gatewayWith(
      adapter({ complete: () => Promise.reject(new TypeError('fetch failed')) }),
      { sink, ledger, caps },
    );

    await expect(
      gateway.complete({ tier: 'M', prompt: 'hold', maxTokens: 16, runId: 'run-7', stage: 'code' }),
    ).rejects.toThrow(AllProvidersFailedError);

    const record = records[0];
    // The cost the gateway reserved before the call, reported as an estimate and attributed.
    expect(record?.estimatedUsd).toBeGreaterThan(0);
    expect(record?.estimatedUsd).toBeLessThan(1);
    expect(record?.runId).toBe('run-7');
    expect(record?.stage).toBe('code');
    // Nothing was reconciled: the reservation is still held, the route has spent nothing, and the
    // priced ledger has no entry that could be read as a charge.
    expect(caps.spentUsd(ROUTE)).toBe(0);
    expect(caps.remainingUsd(ROUTE)).toBeLessThan(1);
    expect(ledger.entries).toEqual([]);
    expect(ledger.unknownUsage).toHaveLength(1);
    expect(ledger.unknownUsage[0]?.estimatedUsd).toBe(record?.estimatedUsd);
  });
});

describe('unknown-usage sink: a failure is reported, never fatal', () => {
  it('keeps the call outcome and the in-memory record when the sink rejects', async () => {
    const ledger = new InMemoryCostLedger();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const gateway = gatewayWith(
        adapter({ complete: () => Promise.reject(new TypeError('fetch failed')) }),
        {
          ledger,
          sink: {
            // A store failure whose message carries a DSN: the warning must not repeat the credential.
            record: () => Promise.reject(new Error('connect postgres://audit:secret@127.0.0.1:55432 refused')),
          },
        },
      );

      await expect(gateway.complete({ tier: 'M', prompt: 'hold', maxTokens: 16 })).rejects.toThrow(
        /all providers failed: openai \(fetch failed; provider usage unknown/,
      );

      expect(gateway.unknownUsageSinkFailureCount()).toBe(1);
      // The in-memory record survives the sink failure, and no estimate became a known cost.
      expect(ledger.unknownUsage).toHaveLength(1);
      expect(ledger.entries).toEqual([]);
      const messages = warn.mock.calls.map((call) => String(call[0]));
      const failure = messages.find((message) => message.includes('unknown-usage sink'));
      expect(failure).toContain('<redacted-url>');
      expect(failure).not.toContain('secret');
    } finally {
      warn.mockRestore();
    }
  });

  it('treats a sink that throws synchronously the same way', async () => {
    const ledger = new InMemoryCostLedger();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const gateway = gatewayWith(
        adapter({ complete: () => Promise.reject(new TypeError('fetch failed')) }),
        {
          ledger,
          sink: {
            record: () => {
              throw new Error('fixture sink refused');
            },
          },
        },
      );

      await expect(gateway.complete({ tier: 'M', prompt: 'hold', maxTokens: 16 })).rejects.toThrow(
        AllProvidersFailedError,
      );
      expect(gateway.unknownUsageSinkFailureCount()).toBe(1);
      expect(ledger.unknownUsage).toHaveLength(1);
      expect(ledger.entries).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it('does not fail a call whose later fallback succeeded', async () => {
    const { sink, records } = collectingSink();
    const ledger = new InMemoryCostLedger();
    const gateway = new DefaultModelGateway({
      providers: {
        openai: adapter({ complete: () => Promise.reject(new TypeError('fetch failed')) }),
        anthropic: adapter({
          id: 'anthropic',
          complete: () =>
            Promise.resolve({
              text: 'answered by the fallback',
              tokensIn: 5,
              tokensOut: 7,
              reasoningTokens: null,
              finishReason: null,
            }),
        }),
      },
      routes: {
        M: [
          { provider: 'openai', model: 'gpt-4.1' },
          { provider: 'anthropic', model: 'claude-sonnet-4-5' },
        ],
      },
      retry: { maxAttempts: 1, baseDelayMs: 0 },
      pricing: PRICING,
      ledger,
      unknownUsageSink: sink,
    });

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const result = await gateway.complete({ tier: 'M', prompt: 'hold', maxTokens: 16 });
      expect(result.text).toBe('answered by the fallback');
      // Exactly one unknown attempt, for the provider that failed, not for the one that answered.
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({ provider: 'openai', reason: 'attempt-failed' });
      expect(ledger.entries).toHaveLength(1);
      expect(ledger.entries[0]).toMatchObject({ provider: 'anthropic', outcome: 'succeeded' });
      expect(gateway.unknownUsageSinkFailureCount()).toBe(0);
    } finally {
      warn.mockRestore();
    }
  });
});
