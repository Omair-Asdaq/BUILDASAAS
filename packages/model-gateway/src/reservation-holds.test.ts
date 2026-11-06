import { describe, expect, it, vi } from 'vitest';

import { ProviderCostCaps, TokenBudget } from './budget.js';
import { BudgetExceededError, ProviderError, ReservationHoldError } from './errors.js';
import { CACHE_ATTRIBUTES, DefaultModelGateway } from './gateway.js';
import { InMemoryCostLedger } from './ledger.js';
import { DEFAULT_PRICING } from './pricing.js';
import { routeKey } from './types.js';
import type {
  ReservationHold,
  ReservationHoldInput,
  ReservationSettlement,
  ReservationStore,
} from './reservations.js';
import type { ProviderAdapter, ProviderCompletionResponse, ProviderStreamEvent } from './types.js';

const ROUTE = routeKey('openai', 'gpt-4.1');

const PRICING = [
  { provider: 'openai' as const, model: 'gpt-4.1', inputPerMillion: 2, outputPerMillion: 8 },
  ...DEFAULT_PRICING,
];

/** A prompt that must never reach the store: a hold is about money, not about what was asked. */
const SECRET_PROMPT = 'ZEBRA-SECRET-PROMPT-TEXT';

const OK_RESPONSE: ProviderCompletionResponse = {
  text: 'answered',
  tokensIn: 10,
  tokensOut: 20,
  reasoningTokens: null,
  finishReason: null,
};

interface FakeStoreOptions {
  /** Refuse the open, as a store that cannot reach Postgres would. */
  failOpen?: boolean;
  failSettle?: boolean;
}

interface FakeStoreLog {
  /** What happened, in order: `open` / `provider` / `settle` / `release`. */
  events: string[];
  opened: ReservationHoldInput[];
  settled: { id: string; actual: ReservationSettlement }[];
  released: string[];
}

/**
 * A store that keeps what it was given and records the order it was asked in. The order is the
 * property under test — a hold written after the provider attempt would still "settle once".
 */
function fakeStore(options: FakeStoreOptions = {}): { store: ReservationStore; log: FakeStoreLog } {
  const log: FakeStoreLog = { events: [], opened: [], settled: [], released: [] };
  let next = 0;
  const store: ReservationStore = {
    open: (input) => {
      log.events.push('open');
      log.opened.push(input);
      if (options.failOpen === true) {
        // A message carrying a DSN: the error the gateway raises must not repeat the credential.
        return Promise.reject(
          new Error('connect postgres://audit:secret@127.0.0.1:55432/holds refused'),
        );
      }
      next += 1;
      return Promise.resolve({ id: `hold-${next}` });
    },
    settle: (id, actual) => {
      log.events.push('settle');
      log.settled.push({ id, actual });
      return options.failSettle === true
        ? Promise.reject(new Error('settle refused'))
        : Promise.resolve();
    },
    release: (id) => {
      log.events.push('release');
      log.released.push(id);
      return Promise.resolve();
    },
    listOpen: () => Promise.resolve<ReservationHold[]>([]),
  };
  return { store, log };
}

/**
 * An adapter whose provider call is recorded in `events` between `open` and `settle`. The `stream`
 * variant records the same event when the stream is started.
 */
function recordingAdapter(
  events: string[],
  outcome: () => Promise<ProviderCompletionResponse>,
  options: { id?: 'openai' | 'anthropic'; stream?: () => AsyncGenerator<ProviderStreamEvent> } = {},
): ProviderAdapter {
  return {
    id: options.id ?? 'openai',
    complete: () => {
      events.push('provider');
      return outcome();
    },
    ...(options.stream === undefined
      ? {}
      : {
          stream: () => {
            events.push('provider');
            return (
              options.stream?.() ??
              (async function* (): AsyncGenerator<ProviderStreamEvent> {
                await Promise.resolve();
              })()
            );
          },
        }),
    embed: () => Promise.resolve([]),
  };
}

function gatewayWith(
  provider: ProviderAdapter,
  options: {
    reservations?: ReservationStore;
    caps?: ProviderCostCaps;
    budget?: TokenBudget;
    ledger?: InMemoryCostLedger;
    fallback?: ProviderAdapter;
  } = {},
): DefaultModelGateway {
  return new DefaultModelGateway({
    providers: {
      openai: provider,
      ...(options.fallback === undefined ? {} : { anthropic: options.fallback }),
    },
    routes: {
      M:
        options.fallback === undefined
          ? [{ provider: 'openai', model: 'gpt-4.1' }]
          : [
              { provider: 'openai', model: 'gpt-4.1' },
              { provider: 'anthropic', model: 'claude-sonnet-4-5' },
            ],
    },
    // One attempt: these tests are about the hold's lifecycle, not about retry timing.
    retry: { maxAttempts: 1, baseDelayMs: 0 },
    pricing: PRICING,
    ...(options.budget === undefined ? {} : { budget: options.budget }),
    ...(options.ledger === undefined ? {} : { ledger: options.ledger }),
    ...(options.caps === undefined ? {} : { providerCaps: options.caps }),
    ...(options.reservations === undefined ? {} : { reservations: options.reservations }),
  });
}

describe('durable hold: written before the provider, settled once for a known outcome', () => {
  it.each(['completion', 'stream'] as const)('does not invoke the provider if aborted while opening a %s hold', async (mode) => {
    const { store, log } = fakeStore();
    const controller = new AbortController();
    const open = store.open.bind(store);
    store.open = async (input) => {
      const hold = await open(input);
      controller.abort();
      return hold;
    };
    const adapter = recordingAdapter(log.events, () => Promise.resolve(OK_RESPONSE), {
      stream: async function* () { await Promise.resolve(); yield { type: 'text', text: 'unexpected' }; },
    });
    const budget = new TokenBudget(100);
    const caps = new ProviderCostCaps({ [ROUTE]: 1 });
    const gateway = gatewayWith(adapter, { reservations: store, budget, caps });
    const request = { tier: 'M' as const, prompt: 'test', maxTokens: 16, signal: controller.signal };
    if (mode === 'completion') {
      await expect(gateway.complete(request)).rejects.toThrow();
    } else {
      await expect(async () => { for await (const _chunk of gateway.stream(request)) { /* consume */ } }).rejects.toThrow();
    }
    expect(log.events).toEqual(['open', 'release']);
    expect(log.released).toEqual(['hold-1']);
    expect(budget.reservedTokens).toBe(0);
    expect(() => caps.reserve(ROUTE, 1)).not.toThrow();
  });
  it.each(['completion', 'stream'] as const)('stops before reservations if the %s guard aborts', async (mode) => {
    const { store, log } = fakeStore();
    const controller = new AbortController();
    const adapter = recordingAdapter(log.events, () => Promise.resolve(OK_RESPONSE), {
      stream: async function* () { await Promise.resolve(); yield { type: 'text', text: 'unexpected' }; },
    });
    const gateway = gatewayWith(adapter, { reservations: store });
    const request = { tier: 'M' as const, prompt: 'test', maxTokens: 16, signal: controller.signal,
      beforeProviderAttempt: () => { controller.abort(); return Promise.resolve(); } };
    if (mode === 'completion') {
      await expect(gateway.complete(request)).rejects.toThrow();
    } else {
      await expect(async () => { for await (const _chunk of gateway.stream(request)) { /* consume */ } }).rejects.toThrow();
    }
    expect(log.events).toEqual([]);
  });
  it('stops a stream when the shared token budget refuses, without trying a fallback', async () => {
    const primary: string[] = [];
    const fallback: string[] = [];
    const checked: string[] = [];
    const budget = new TokenBudget(0);
    const stream = async function* (): AsyncGenerator<ProviderStreamEvent> {
      await Promise.resolve();
      yield { type: 'text', text: 'unexpected' };
    };
    const gateway = gatewayWith(recordingAdapter(primary, () => Promise.resolve(OK_RESPONSE), { stream }), {
      budget,
      fallback: recordingAdapter(fallback, () => Promise.resolve(OK_RESPONSE), { id: 'anthropic', stream }),
    });
    await expect(async () => {
      for await (const _chunk of gateway.stream({
        tier: 'M', prompt: 'hold', maxTokens: 16,
        beforeProviderAttempt: (target) => { checked.push(target.provider); return Promise.resolve(); },
      })) { /* consume */ }
    }).rejects.toBeInstanceOf(BudgetExceededError);
    expect(primary).toEqual([]);
    expect(fallback).toEqual([]);
    expect(checked).toEqual(['openai']);
    expect(budget.reservedTokens).toBe(0);
  });

  it('keeps an unknown first attempt held and stops before invoking the fallback', async () => {
    const primary: string[] = [];
    const fallback: string[] = [];
    const budget = new TokenBudget(17);
    const failed = async function* (): AsyncGenerator<ProviderStreamEvent> {
      await Promise.resolve();
      throw new ProviderError('openai', 500, 'fixture lost response');
    };
    const fallbackStream = async function* (): AsyncGenerator<ProviderStreamEvent> {
      await Promise.resolve();
      yield { type: 'text', text: 'unexpected' };
    };
    const gateway = gatewayWith(recordingAdapter(primary, () => Promise.resolve(OK_RESPONSE), { stream: failed }), {
      budget, fallback: recordingAdapter(fallback, () => Promise.resolve(OK_RESPONSE), { id: 'anthropic', stream: fallbackStream }),
    });
    await expect(async () => {
      for await (const _chunk of gateway.stream({ tier: 'M', prompt: 'hold', maxTokens: 16 })) { /* consume */ }
    }).rejects.toBeInstanceOf(BudgetExceededError);
    expect(primary).toEqual(['provider']);
    expect(fallback).toEqual([]);
    expect(budget.reservedTokens).toBe(17);
    expect(budget.spentTokens).toBe(0);
  });
  it('records unpriced usage as unknown rather than a free provider call', async () => {
    const { store, log } = fakeStore();
    const ledger = new InMemoryCostLedger();
    const attributes: Record<string, unknown> = {};
    const gateway = new DefaultModelGateway({
      providers: { openai: recordingAdapter(log.events, () => Promise.resolve(OK_RESPONSE)) },
      routes: { M: [{ provider: 'openai', model: 'unpriced-model' }] },
      pricing: [], ledger, reservations: store,
      span: { setAttribute: (key, value) => { attributes[key] = value; } },
    });
    const request = { tier: 'M' as const, prompt: 'price unknown', maxTokens: 16 };
    const first = await gateway.complete(request);
    expect(first.costUsd).toBeNull();
    expect(ledger.entries[0]?.costUsd).toBeNull();
    expect(ledger.totalUsd()).toBeNull();
    expect(log.settled).toHaveLength(0);
    expect(log.released).toHaveLength(0);
    const cached = await gateway.complete(request);
    expect(cached.costUsd).toBe(0); // this request made no new provider call
    expect(ledger.entries[1]?.savedUsd).toBeNull();
    expect(ledger.savedUsd()).toBeNull();
    expect(attributes[CACHE_ATTRIBUTES.savedUsdKnown]).toBe(false);
  });

  it('accepts an explicit zero model price as a zero estimate', async () => {
    const ledger = new InMemoryCostLedger();
    const gateway = new DefaultModelGateway({
      providers: { openai: recordingAdapter([], () => Promise.resolve(OK_RESPONSE)) },
      routes: { M: [{ provider: 'openai', model: 'free-model' }] },
      pricing: [{ provider: 'openai', model: 'free-model', inputPerMillion: 0, outputPerMillion: 0 }],
      ledger,
    });
    expect((await gateway.complete({ tier: 'M', prompt: 'explicit zero' })).costUsd).toBe(0);
    expect(ledger.totalUsd()).toBe(0);
  });

  it('keeps an unpriced hold open for a failed call with reported tokens', async () => {
    const { store, log } = fakeStore();
    const ledger = new InMemoryCostLedger();
    const adapter = recordingAdapter(log.events, () => Promise.reject(
      new ProviderError('openai', 400, 'fixture failure', { tokensIn: 10, tokensOut: 1 }),
    ));
    const gateway = new DefaultModelGateway({
      providers: { openai: adapter }, routes: { M: [{ provider: 'openai', model: 'unpriced' }] },
      pricing: [], ledger, reservations: store, retry: { maxAttempts: 1, baseDelayMs: 0 },
    });
    await expect(gateway.complete({ tier: 'M', prompt: 'failed' })).rejects.toThrow();
    expect(ledger.entries[0]).toMatchObject({ outcome: 'failed', costUsd: null, tokensIn: 10 });
    expect(log.settled).toHaveLength(0);
    expect(log.released).toHaveLength(0);
  });

  it('leaves a successful unpriced stream hold open and records unknown cost', async () => {
    const { store, log } = fakeStore();
    const ledger = new InMemoryCostLedger();
    const adapter = recordingAdapter(log.events, () => Promise.resolve(OK_RESPONSE), {
      stream: async function* () {
        await Promise.resolve();
        yield { type: 'text', text: 'ok' };
        yield { type: 'done', tokensIn: 10, tokensOut: 2, reasoningTokens: null, finishReason: null };
      },
    });
    const gateway = new DefaultModelGateway({
      providers: { openai: adapter }, routes: { M: [{ provider: 'openai', model: 'unpriced' }] },
      pricing: [], ledger, reservations: store,
    });
    let text = '';
    for await (const part of gateway.stream({ tier: 'M', prompt: 'stream' })) text += part;
    expect(text).toBe('ok');
    expect(ledger.entries[0]).toMatchObject({ outcome: 'succeeded', costUsd: null });
    expect(log.settled).toHaveLength(0);
  });

  it('opens the hold before the provider call and settles it with the reported usage', async () => {
    const { store, log } = fakeStore();

    const gateway = gatewayWith(
      recordingAdapter(log.events, () => Promise.resolve(OK_RESPONSE)),
      {
        reservations: store,
      },
    );

    const result = await gateway.complete({
      tier: 'M',
      prompt: SECRET_PROMPT,
      maxTokens: 16,
      runId: 'run-9',
      stage: 'code',
    });

    // The order is the guarantee: a hold written after the attempt would leave a window a restart
    // could not see.
    expect(log.events).toEqual(['open', 'provider', 'settle']);
    expect(log.settled).toEqual([
      { id: 'hold-1', actual: { actualTokens: 30, actualUsd: result.costUsd } },
    ]);
    expect(log.released).toEqual([]);
    expect(log.opened).toHaveLength(1);
    expect(log.opened[0]).toMatchObject({
      route: ROUTE,
      provider: 'openai',
      model: 'gpt-4.1',
      runId: 'run-9',
      stage: 'code',
      // No per-route cost cap was configured, so no USD was reserved — `null`, never a zero.
      estimatedUsd: null,
    });
    expect(log.opened[0]?.estimatedTokens).toBeGreaterThan(0);
    // The hold names the route and the money, not the prompt.
    expect(JSON.stringify(log.opened)).not.toContain(SECRET_PROMPT);
  });

  it('records the USD reservation it took when a cost cap is configured', async () => {
    const { store, log } = fakeStore();
    const caps = new ProviderCostCaps({ [ROUTE]: 1 });

    const gateway = gatewayWith(
      recordingAdapter(log.events, () => Promise.resolve(OK_RESPONSE)),
      {
        reservations: store,
        caps,
      },
    );
    await gateway.complete({ tier: 'M', prompt: 'hold', maxTokens: 16 });

    const reservedUsd = log.opened[0]?.estimatedUsd;
    expect(reservedUsd).not.toBeNull();
    expect(reservedUsd).toBeGreaterThan(0);
    expect(reservedUsd).toBeLessThan(1);
    // The settled actual is the priced cost of what the provider reported, not the reservation.
    const pricedActual = (10 * 2) / 1_000_000 + (20 * 8) / 1_000_000;
    expect(log.settled[0]?.actual.actualUsd).toBeCloseTo(pricedActual, 9);
  });

  it('settles a failed attempt that still reported usage', async () => {
    const { store, log } = fakeStore();
    const gateway = gatewayWith(
      recordingAdapter(log.events, () =>
        Promise.reject(
          new ProviderError('openai', 400, 'bad request', {
            tokensIn: 100,
            tokensOut: 25,
          }),
        ),
      ),
      { reservations: store },
    );

    await expect(gateway.complete({ tier: 'M', prompt: 'hold', maxTokens: 16 })).rejects.toThrow(
      /all providers failed/,
    );

    expect(log.events).toEqual(['open', 'provider', 'settle']);
    expect(log.settled).toHaveLength(1);
    expect(log.settled[0]?.actual.actualTokens).toBe(125);
    expect(log.settled[0]?.actual.actualUsd).toBeGreaterThan(0);
  });
});

describe('durable hold: an unknown outcome leaves the hold open', () => {
  it('keeps the hold open when the provider answered nothing, and records the attempt as unknown', async () => {
    const { store, log } = fakeStore();
    const ledger = new InMemoryCostLedger();
    const gateway = gatewayWith(
      recordingAdapter(log.events, () => Promise.reject(new TypeError('fetch failed'))),
      { reservations: store, ledger },
    );

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await expect(gateway.complete({ tier: 'M', prompt: 'hold', maxTokens: 16 })).rejects.toThrow(
        /provider usage unknown/,
      );
    } finally {
      warn.mockRestore();
    }

    // Opened and never closed: the attempt may have been processed, so the money stays reserved.
    expect(log.events).toEqual(['open', 'provider']);
    expect(log.settled).toEqual([]);
    expect(log.released).toEqual([]);
    // The existing unknown-usage record is still written, and nothing is charged as a known cost.
    expect(ledger.unknownUsage).toHaveLength(1);
    expect(ledger.entries).toEqual([]);
  });

  it('keeps the hold open when the caller aborts after the provider was invoked', async () => {
    const { store, log } = fakeStore();
    const controller = new AbortController();
    const gateway = gatewayWith(
      recordingAdapter(log.events, () => {
        controller.abort();
        return Promise.reject(new Error('the caller stopped waiting'));
      }),
      { reservations: store },
    );

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await expect(
        gateway.complete({
          tier: 'M',
          prompt: 'hold',
          maxTokens: 16,
          signal: controller.signal,
        }),
      ).rejects.toThrow(/the caller stopped waiting/);
    } finally {
      warn.mockRestore();
    }

    expect(log.events).toEqual(['open', 'provider']);
    expect(log.settled).toEqual([]);
    expect(log.released).toEqual([]);
  });
});

describe('durable hold: a store that cannot be written fails the call closed', () => {
  it('never calls the provider, releases the local reservations, and does not fall back', async () => {
    const { store, log } = fakeStore({ failOpen: true });
    const ledger = new InMemoryCostLedger();
    const caps = new ProviderCostCaps({ [ROUTE]: 1 });
    const budget = new TokenBudget(1_000_000);
    const fallbackEvents: string[] = [];

    const gateway = gatewayWith(
      recordingAdapter(log.events, () => Promise.resolve(OK_RESPONSE)),
      {
        reservations: store,
        caps,
        budget,
        ledger,
        // A fallback exists and must not be reached: it would have no durable hold either.
        fallback: recordingAdapter(fallbackEvents, () => Promise.resolve(OK_RESPONSE), {
          id: 'anthropic',
        }),
      },
    );

    await expect(gateway.complete({ tier: 'M', prompt: 'hold', maxTokens: 16 })).rejects.toThrow(
      ReservationHoldError,
    );

    expect(log.events).toEqual(['open']);
    expect(fallbackEvents).toEqual([]);
    // The local reservations the gateway took before the failed open are returned, exactly once.
    expect(budget.reservedTokens).toBe(0);
    expect(caps.remainingUsd(ROUTE)).toBe(1);
    expect(ledger.entries).toEqual([]);
  });

  it('redacts a credential-bearing store error and names the route', async () => {
    const { store } = fakeStore({ failOpen: true });
    const gateway = gatewayWith(
      recordingAdapter([], () => Promise.resolve(OK_RESPONSE)),
      {
        reservations: store,
      },
    );

    const error = await gateway
      .complete({ tier: 'M', prompt: 'hold', maxTokens: 16 })
      .then(() => null)
      .catch((reason: unknown) => reason as Error);
    expect(error).toBeInstanceOf(ReservationHoldError);
    expect(error?.message).toContain(ROUTE);
    expect(error?.message).toContain('was not called');
    expect(error?.message).toContain('<redacted-url>');
    expect(error?.message).not.toContain('secret');
  });

  it('opens no hold for a call the cost cap refuses before any attempt', async () => {
    const { store, log } = fakeStore();
    const caps = new ProviderCostCaps({ [ROUTE]: 0 });
    const gateway = gatewayWith(
      recordingAdapter(log.events, () => Promise.resolve(OK_RESPONSE)),
      {
        reservations: store,
        caps,
      },
    );

    await expect(gateway.complete({ tier: 'M', prompt: 'hold', maxTokens: 16 })).rejects.toThrow(
      /cost cap exceeded/,
    );
    // The refusal happens before the hold: nothing was reserved, so nothing has to be released.
    expect(log.events).toEqual([]);
    expect(log.opened).toEqual([]);
  });
});

describe('durable hold: a failing settle never changes the result', () => {
  it('warns, counts the failure and returns the completion', async () => {
    const { store, log } = fakeStore({ failSettle: true });
    const gateway = gatewayWith(
      recordingAdapter(log.events, () => Promise.resolve(OK_RESPONSE)),
      {
        reservations: store,
      },
    );

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let text: string | undefined;
    let messages: string[] = [];
    try {
      const result = await gateway.complete({ tier: 'M', prompt: 'hold', maxTokens: 16 });
      text = result.text;
      // Read before the restore: restoring the spy clears its recorded calls.
      messages = warn.mock.calls.map((call) => String(call[0]));
    } finally {
      warn.mockRestore();
    }

    expect(text).toBe('answered');
    expect(gateway.reservationStoreFailureCount()).toBe(1);
    expect(messages.some((message) => message.includes('could not be settled'))).toBe(true);
    // The hold is left open, which is the conservative direction: its headroom stays reserved.
    expect(log.settled).toHaveLength(1);
    expect(log.released).toEqual([]);
  });
});

describe('durable hold: no store behaves exactly as before', () => {
  it('calls the provider once and never consults a hold', async () => {
    const events: string[] = [];
    const gateway = gatewayWith(recordingAdapter(events, () => Promise.resolve(OK_RESPONSE)));

    const result = await gateway.complete({ tier: 'M', prompt: 'hold', maxTokens: 16 });
    expect(result.text).toBe('answered');
    expect(events).toEqual(['provider']);
    expect(gateway.reservationStoreFailureCount()).toBe(0);
  });
});

describe('durable hold: the streamed path holds the same reservation', () => {
  it('settles the hold from the stream final usage', async () => {
    const { store, log } = fakeStore();
    const gateway = gatewayWith(
      recordingAdapter(log.events, () => Promise.resolve(OK_RESPONSE), {
        stream: async function* (): AsyncGenerator<ProviderStreamEvent> {
          await Promise.resolve();
          yield { type: 'text', text: 'first' };
          yield { type: 'text', text: ' second' };
          yield {
            type: 'done',
            tokensIn: 5,
            tokensOut: 7,
            reasoningTokens: null,
            finishReason: 'stop',
          };
        },
      }),
      { reservations: store },
    );

    const chunks: string[] = [];
    for await (const chunk of gateway.stream({ tier: 'M', prompt: 'hold', maxTokens: 16 })) {
      chunks.push(chunk);
    }

    expect(chunks.join('')).toBe('first second');
    expect(log.events).toEqual(['open', 'provider', 'settle']);
    expect(log.settled[0]?.actual.actualTokens).toBe(12);
  });

  it('keeps the hold open when the stream ended without its usage', async () => {
    const { store, log } = fakeStore();
    const gateway = gatewayWith(
      recordingAdapter(log.events, () => Promise.resolve(OK_RESPONSE), {
        stream: async function* (): AsyncGenerator<ProviderStreamEvent> {
          await Promise.resolve();
          yield { type: 'text', text: 'partial' };
          // No `done`: the answer is incomplete and its usage is unknown.
        },
      }),
      { reservations: store },
    );

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await expect(async () => {
        for await (const _chunk of gateway.stream({ tier: 'M', prompt: 'hold', maxTokens: 16 })) {
          // Consume; the throw comes after the text.
        }
      }).rejects.toThrow(/stream ended without a final event/);
    } finally {
      warn.mockRestore();
    }

    expect(log.events).toEqual(['open', 'provider']);
    expect(log.settled).toEqual([]);
    expect(log.released).toEqual([]);
  });

  it('does not fall back to the next provider when the hold cannot be opened', async () => {
    const { store, log } = fakeStore({ failOpen: true });
    const fallbackEvents: string[] = [];
    const stream = async function* (): AsyncGenerator<ProviderStreamEvent> {
      await Promise.resolve();
      yield { type: 'done', tokensIn: 1, tokensOut: 1, reasoningTokens: null, finishReason: null };
    };
    const gateway = gatewayWith(
      recordingAdapter(log.events, () => Promise.resolve(OK_RESPONSE), { stream }),
      {
        reservations: store,
        fallback: recordingAdapter(fallbackEvents, () => Promise.resolve(OK_RESPONSE), {
          id: 'anthropic',
          stream,
        }),
      },
    );

    await expect(async () => {
      for await (const _chunk of gateway.stream({ tier: 'M', prompt: 'hold', maxTokens: 16 })) {
        // Never reached: the hold could not be written, so the provider was never called.
      }
    }).rejects.toThrow(ReservationHoldError);

    expect(log.events).toEqual(['open']);
    expect(fallbackEvents).toEqual([]);
  });
});

describe('ProviderCostCaps.recover: a restart re-applies a hold without the cap check', () => {
  it('reduces the remaining headroom by the hold', () => {
    const caps = new ProviderCostCaps({ [ROUTE]: 1 });
    caps.recover(ROUTE, 0.25);
    expect(caps.remainingUsd(ROUTE)).toBeCloseTo(0.75, 6);
    // The hold is not spend: nothing was charged to the route.
    expect(caps.spentUsd(ROUTE)).toBe(0);
  });

  it('leaves zero headroom, not free headroom, when the hold is larger than the cap', () => {
    const caps = new ProviderCostCaps({ [ROUTE]: 0.5 });
    caps.recover(ROUTE, 2);
    expect(caps.remainingUsd(ROUTE)).toBe(0);
  });

  it('refuses a hold that is not a finite, non-negative amount', () => {
    const caps = new ProviderCostCaps({ [ROUTE]: 1 });
    expect(() => caps.recover(ROUTE, -1)).toThrow(BudgetExceededError);
    expect(() => caps.recover(ROUTE, Number.NaN)).toThrow(BudgetExceededError);
    expect(() => caps.recover(ROUTE, Number.POSITIVE_INFINITY)).toThrow(BudgetExceededError);
  });

  it('has nothing to hold for a route with no configured cap', () => {
    const caps = new ProviderCostCaps({});
    caps.recover(ROUTE, 5);
    expect(caps.remainingUsd(ROUTE)).toBeNull();
    expect(caps.spentUsd(ROUTE)).toBe(0);
  });
});
