import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { describe, expect, it } from 'vitest';

import {
  AnthropicAdapter,
  DefaultModelGateway,
  InMemoryCostLedger,
  OpenAiAdapter,
  callerAbortError,
  guardedTransport,
  requestSignal,
} from './index.js';
import type {
  HttpResponse,
  ProviderAdapter,
  ProviderId,
  Transport,
} from './index.js';

function jsonResponse(status: number, body: unknown): HttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  };
}

/** The signal's own reason as an Error, or the standard abort error when it carries none. */
function reasonOf(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : callerAbortError(signal);
}

/** Resolves once `signal` aborts, with the signal's own reason so a test can name the error. */
function aborted(signal: AbortSignal): Promise<never> {
  return new Promise<never>((_, reject) => {
    if (signal.aborted) {
      reject(reasonOf(signal));
      return;
    }
    signal.addEventListener('abort', () => reject(reasonOf(signal)), {
      once: true,
    });
  });
}

describe('the caller signal is combined with the guard timeout, not substituted for it', () => {
  it('keeps the timeout when the caller offers no signal', async () => {
    const signal = requestSignal({}, 20);
    expect(signal.aborted).toBe(false);
    await expect(aborted(signal)).rejects.toThrow(/timeout|signal/i);
    expect(signal.aborted).toBe(true);
  });

  it('aborts with the caller, long before a timeout that has not fired', async () => {
    const caller = new AbortController();
    const signal = requestSignal({ signal: caller.signal }, 30_000);
    expect(signal.aborted).toBe(false);

    caller.abort(new Error('the run was canceled'));

    // The combined signal carries the caller's reason, and the 30 s timeout never had to fire.
    await expect(aborted(signal)).rejects.toThrow('the run was canceled');
    expect(signal.aborted).toBe(true);
  });

  it('is already aborted when the caller signal already was', () => {
    const caller = new AbortController();
    caller.abort();
    expect(requestSignal({ signal: caller.signal }, 30_000).aborted).toBe(true);
  });
});

describe('the guarded transport honours a caller abort before its own timeout', () => {
  /** A local server whose `/slow` answer outlives every guard in these tests. */
  async function withServer(
    run: (port: number) => Promise<void>,
  ): Promise<void> {
    const server = createServer((request, response) => {
      const delayMs = request.url === '/slow' ? 5_000 : 10;
      setTimeout(() => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"ok":true}');
      }, delayMs);
    });
    await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      await run(port);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  it('ends a slow call when the caller aborts, before the 2 s guard would', async () => {
    await withServer(async (port) => {
      const transport = guardedTransport({ allowInsecureLocalhost: true, timeoutMs: 2_000 });
      const caller = new AbortController();
      const started = Date.now();
      const pending = transport(`http://localhost:${String(port)}/slow`, {
        method: 'GET',
        headers: {},
        signal: caller.signal,
      });
      setTimeout(() => caller.abort(new Error('stop the call')), 25);

      // The bound is the caller's abort, not the guard: a transport that ignored `init.signal` could
      // only answer this at the 2 s timeout.
      await expect(pending).rejects.toThrow(/stop the call|aborted/i);
      expect(Date.now() - started).toBeLessThan(1_500);
    });
  }, 10_000);

  it('still ends at its own timeout when no caller signal is present', async () => {
    await withServer(async (port) => {
      const transport = guardedTransport({ allowInsecureLocalhost: true, timeoutMs: 300 });
      const started = Date.now();
      await expect(
        transport(`http://localhost:${String(port)}/slow`, { method: 'GET', headers: {} }),
      ).rejects.toThrow(/aborted|timeout/i);
      // The unchanged path: the guard's ceiling is what ended it.
      expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    });
  }, 10_000);
});

describe('provider adapters forward the caller signal to their transport', () => {
  it('passes it on an OpenAI completion and does not serialise it into the body', async () => {
    let seen: AbortSignal | undefined;
    let body = '';
    const transport: Transport = (_url, init) => {
      seen = init.signal;
      body = init.body ?? '';
      return Promise.resolve(
        jsonResponse(200, {
          choices: [{ message: { content: 'hi' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      );
    };
    const adapter = new OpenAiAdapter({ apiKey: 'k', transport });
    const caller = new AbortController();
    await adapter.complete({ model: 'gpt-4.1', prompt: 'hello', signal: caller.signal });

    expect(seen).toBe(caller.signal);
    expect(body).not.toContain('signal');
    expect(JSON.parse(body)).toMatchObject({ model: 'gpt-4.1' });
  });

  it('passes it on an Anthropic completion', async () => {
    let seen: AbortSignal | undefined;
    const transport: Transport = (_url, init) => {
      seen = init.signal;
      return Promise.resolve(
        jsonResponse(200, {
          content: [{ type: 'text', text: 'hi' }],
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
      );
    };
    const adapter = new AnthropicAdapter({ apiKey: 'k', transport });
    const caller = new AbortController();
    await adapter.complete({ model: 'claude', prompt: 'hello', signal: caller.signal });

    expect(seen).toBe(caller.signal);
  });
});

describe('a caller abort stops the call rather than spending on the next provider', () => {
  /** A provider that never answers on its own: only the caller's abort settles it. */
  function hangingAdapter(id: ProviderId, calls: ProviderId[]): ProviderAdapter {
    return {
      id,
      complete: (request) => {
        calls.push(id);
        return aborted(request.signal ?? new AbortController().signal);
      },
      embed: () => Promise.reject(new Error('no embeddings')),
    };
  }

  it('raises the abort, attempts one provider, and keeps the usage unknown', async () => {
    const calls: ProviderId[] = [];
    const guarded: string[] = [];
    const ledger = new InMemoryCostLedger();
    const gateway = new DefaultModelGateway({
      providers: {
        anthropic: hangingAdapter('anthropic', calls),
        // A fallback that would answer instantly: if the abort did not stop the chain, this provider
        // would be called and its answer returned, which is the spend and the outcome under test.
        openai: {
          id: 'openai',
          complete: () => {
            calls.push('openai');
            return Promise.resolve({ text: 'answered anyway', tokensIn: 1, tokensOut: 1, reasoningTokens: null, finishReason: 'stop' });
          },
          embed: () => Promise.reject(new Error('no embeddings')),
        },
      },
      routes: {
        M: [
          { provider: 'anthropic', model: 'claude-sonnet-4-5' },
          { provider: 'openai', model: 'gpt-4.1' },
        ],
      },
      ledger,
      sleep: () => Promise.resolve(),
    });

    const caller = new AbortController();
    setTimeout(() => caller.abort(new Error('cancellation was requested')), 20);

    await expect(
      gateway.complete({
        tier: 'M',
        prompt: 'hi',
        signal: caller.signal,
        // The guard still runs: an abort is not a reason to skip the pre-effect check.
        beforeProviderAttempt: (target) => {
          guarded.push(target.provider);
        },
      }),
    ).rejects.toThrow('cancellation was requested');

    // One attempt, no fallback: the second provider is never called and its answer is never returned.
    expect(calls).toEqual(['anthropic']);
    expect(guarded).toEqual(['anthropic']);
    // The provider was invoked and reported nothing, so the spend is unknown — not zero and not refunded.
    expect(ledger.unknownUsage).toHaveLength(1);
    expect(ledger.entries).toHaveLength(0);
  }, 10_000);

  it('refuses before the provider when the signal is already aborted', async () => {
    const calls: ProviderId[] = [];
    const guarded: string[] = [];
    const gateway = new DefaultModelGateway({
      providers: { anthropic: hangingAdapter('anthropic', calls) },
      routes: { M: [{ provider: 'anthropic', model: 'claude-sonnet-4-5' }] },
    });
    const caller = new AbortController();
    caller.abort();

    await expect(
      gateway.complete({
        tier: 'M',
        prompt: 'hi',
        signal: caller.signal,
        beforeProviderAttempt: (target) => {
          guarded.push(target.provider);
        },
      }),
    ).rejects.toThrow(/abort/i);
    expect(calls).toEqual([]);
    expect(guarded).toEqual([]);
  });

  it('serves a cache hit only when no abort has fired', async () => {
    const transport: Transport = () =>
      Promise.resolve(
        jsonResponse(200, {
          choices: [{ message: { content: 'cached answer' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      );
    const gateway = new DefaultModelGateway({
      providers: { openai: new OpenAiAdapter({ apiKey: 'k', transport }) },
      routes: { M: [{ provider: 'openai', model: 'gpt-4.1' }] },
    });
    const first = await gateway.complete({ tier: 'M', prompt: 'same' });
    expect(first.cached).toBe(false);

    const caller = new AbortController();
    caller.abort();
    // The entry is in the cache, and it is still not served: the caller asked the call to stop.
    await expect(
      gateway.complete({ tier: 'M', prompt: 'same', signal: caller.signal }),
    ).rejects.toThrow(/abort/i);
  });
});
