import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { describe, expect, it } from 'vitest';
import {
  TokenBudget,
  ProviderCostCaps,
  assertSafeOutboundUrl,
  dispatcherTimeouts,
  estimateTokens,
  guardedTransport,
  guardedLookup,
  isPrivateHost,
  toFiniteInt,
} from './index.js';

describe('outbound request guard (SSRF defense)', () => {
  it('allows https to a public host', () => {
    expect(assertSafeOutboundUrl('https://api.anthropic.com/v1/messages').hostname).toBe('api.anthropic.com');
  });

  it('blocks non-https schemes', () => {
    for (const url of ['http://api.example.com', 'file:///etc/passwd', 'ftp://x']) {
      expect(() => assertSafeOutboundUrl(url), url).toThrow(/scheme|not allowed/);
    }
  });

  it('blocks loopback, private ranges and the metadata address', () => {
    for (const url of [
      'https://127.0.0.1/x',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.5/x',
      'https://192.168.1.1/x',
      'https://172.16.0.1/x',
      'https://[::1]/x',
      'https://[fe90::1]/x',
      'https://[febf::1]/x',
      'https://100.100.1.2/x',
      'https://localhost./x',
    ]) {
      expect(() => assertSafeOutboundUrl(url), url).toThrow(/private or link-local/);
    }
  });

  it('blocks credentials embedded in the url', () => {
    expect(() => assertSafeOutboundUrl('https://user:pass@api.example.com')).toThrow(/credentials/);
  });

  it('only permits localhost with an explicit dev flag', () => {
    expect(() => assertSafeOutboundUrl('http://localhost:8080')).toThrow();
    expect(assertSafeOutboundUrl('http://localhost:8080', { allowInsecureLocalhost: true }).port).toBe('8080');
  });

  it('honours an explicit host allowlist', () => {
    expect(() =>
      assertSafeOutboundUrl('https://evil.example.com', { allowedHosts: ['api.example.com'] }),
    ).toThrow(/not allowlisted/);
  });

  it('rejects mixed public and private DNS answers before giving any to a socket', async () => {
    const resolve = guardedLookup({}, (_host, _options, callback) => callback(null, [
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ]));
    const result = await new Promise<Error | null>((done) => resolve('public.example', { all: true }, (error) => done(error)));
    expect(result?.message).toMatch(/unsafe/);
  });

  it('normalizes expanded IPv6 answers before checking private ranges', () => {
    expect(isPrivateHost('0:0:0:0:0:0:0:1')).toBe(true);
    expect(isPrivateHost('0:0:0:0:0:ffff:7f00:1')).toBe(true);
    expect(isPrivateHost('fe90:0:0:0:0:0:0:1')).toBe(true);
  });

  it('blocks non-global and translated private IP addresses in URLs', () => {
    for (const host of [
      '198.18.0.1', '198.19.255.255', '192.0.0.9', '192.0.2.1', '203.0.113.1',
      '224.0.0.1', '255.255.255.255', '[64:ff9b::a00:1]', '[64:ff9b::7f00:1]',
      '[2002:a00:1::1]', '[2002:c0a8:101::1]', '[64:ff9b:1::1]',
      '[100::1]', '[100:0:0:1::1]', '[2001:db8::1]', '[2001:2::1]',
      '[3fff::1]', '[5f00::1]', '[ff02::1]',
    ]) {
      expect(() => assertSafeOutboundUrl(`https://${host}/`), host).toThrow(/private or link-local/);
    }
    expect(isPrivateHost('64:ff9b::5db8:d822')).toBe(false);
    expect(isPrivateHost('2002:5db8:d822::1')).toBe(false);
    expect(isPrivateHost('93.184.216.34')).toBe(false);
    expect(isPrivateHost('198.20.0.1')).toBe(false);
    expect(isPrivateHost('2001:4860:4860::8888')).toBe(false);
  });

  it('rejects a DNS answer containing a translated private IP address', async () => {
    const resolve = guardedLookup({}, (_host, _options, callback) => callback(null, [
      { address: '64:ff9b::a00:1', family: 6 },
    ]));
    const result = await new Promise<Error | null>((done) => resolve('public.example', { all: true }, (error) => done(error)));
    expect(result?.message).toMatch(/unsafe/);
  });

  it('returns the checked DNS answers to the socket and restricts local-dev resolution', async () => {
    const publicLookup = guardedLookup({}, (_host, _options, callback) => callback(null, [
      { address: '93.184.216.34', family: 4 },
    ]));
    const address = await new Promise<string | undefined>((done, reject) => publicLookup('public.example', {}, (error, result) => {
      if (error !== null) reject(error); else done(typeof result === 'string' ? result : undefined);
    }));
    expect(address).toBe('93.184.216.34');
    const localLookup = guardedLookup({ allowInsecureLocalhost: true }, (_host, _options, callback) => callback(null, [
      { address: '10.0.0.1', family: 4 },
    ]));
    const error = await new Promise<Error | null>((done) => localLookup('localhost', {}, (problem) => done(problem)));
    expect(error?.message).toMatch(/unsafe/);
  });

  it('blocks a public-looking hostname resolving to loopback before opening a socket', async () => {
    let connections = 0;
    let lookups = 0;
    const server = createServer((_request, response) => response.end('fixture'));
    server.on('connection', () => { connections++; });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const transport = guardedTransport({ timeoutMs: 3000 }, (_host, _options, callback) => {
        lookups++;
        callback(null, [{ address: '127.0.0.1', family: 4 }]);
      });
      await expect(transport(`https://public.example:${String(port)}/`, { method: 'GET', headers: {} })).rejects.toThrow();
      expect(lookups).toBe(1);
      expect(connections).toBe(0);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 10_000);

  it('does not follow an allowed loopback host redirect to a different host', async () => {
    let destinationCalls = 0;
    const destination = createServer((_request, response) => { destinationCalls++; response.end('fixture'); });
    await new Promise<void>((resolve) => destination.listen(0, '127.0.0.1', resolve));
    const port = (destination.address() as AddressInfo).port;
    const source = createServer((_request, response) => {
      response.writeHead(302, { location: `http://127.0.0.1:${String(port)}/redirected` });
      response.end();
    });
    await new Promise<void>((resolve) => source.listen(0, 'localhost', resolve));
    const sourcePort = (source.address() as AddressInfo).port;
    try {
      const transport = guardedTransport({ allowInsecureLocalhost: true, allowedHosts: ['localhost'], timeoutMs: 3000 });
      const response = await transport(`http://localhost:${String(sourcePort)}/`, { method: 'GET', headers: {} });
      expect(response.status).toBe(302);
      expect(destinationCalls).toBe(0);
    } finally {
      source.closeAllConnections(); destination.closeAllConnections();
      await Promise.all([
        new Promise<void>((resolve) => source.close(() => resolve())),
        new Promise<void>((resolve) => destination.close(() => resolve())),
      ]);
    }
  }, 10_000);

  it('rejects a non-positive or non-finite guard timeout up front', () => {
    expect(() => guardedTransport({ timeoutMs: 0 })).toThrow(/timeoutMs/);
    expect(() => guardedTransport({ timeoutMs: Number.NaN })).toThrow(/timeoutMs/);
  });

  it('lets the HTTP client wait as long as the guard does, not 300 s', () => {
    expect(dispatcherTimeouts(600_000)).toEqual({ headersTimeout: 600_000, bodyTimeout: 600_000 });
  });

  it('answers through its own client, and aborts a slow answer at the guard timeout', async () => {
    const server = createServer((request, response) => {
      // Generous margins: this is a real socket, and a saturated workspace run can delay timers far
      // past the few hundred milliseconds the semantics need. The slow answer must outlive the guard.
      const delayMs = request.url === '/slow' ? 10_000 : 50;
      setTimeout(() => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"ok":true}');
      }, delayMs);
    });
    await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
    const { port } = server.address() as AddressInfo;
    const transport = guardedTransport({ allowInsecureLocalhost: true, timeoutMs: 3_000 });
    try {
      const fast = await transport(`http://localhost:${String(port)}/fast`, { method: 'GET', headers: {} });
      expect([fast.status, await fast.json()]).toEqual([200, { ok: true }]);
      await expect(
        transport(`http://localhost:${String(port)}/slow`, { method: 'GET', headers: {} }),
      ).rejects.toThrow(/aborted|timeout/i);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 15_000);
});

describe('untrusted provider numbers', () => {
  it('coerces to a finite non-negative integer', () => {
    expect(toFiniteInt('42')).toBe(42);
    expect(toFiniteInt(1.9)).toBe(1);
    expect(toFiniteInt(-5)).toBe(0);
    expect(toFiniteInt(Number.NaN)).toBe(0);
    expect(toFiniteInt(Number.POSITIVE_INFINITY)).toBe(0);
    expect(toFiniteInt('abc')).toBe(0);
    expect(toFiniteInt(null)).toBe(0);
  });

  it('rejects an invalid maxTokens before it can bypass the budget', () => {
    expect(() => estimateTokens({ tier: 'M', prompt: 'hi', maxTokens: Number.NaN })).toThrow(/invalid maxTokens/);
    expect(() => estimateTokens({ tier: 'M', prompt: 'hi', maxTokens: -1 })).toThrow(/invalid maxTokens/);
  });

  it('charges non-ASCII text at least one token per code point', () => {
    // A flat `/4` would count these three code points as one token; they are closer to three.
    expect(estimateTokens({ tier: 'M', prompt: '日本語', maxTokens: 0 })).toBeGreaterThanOrEqual(3);
    // ASCII keeps the ~4-chars-per-token estimate.
    expect(estimateTokens({ tier: 'M', prompt: 'abcd', maxTokens: 0 })).toBe(1);
  });

  it('includes the system message in the pre-call estimate', () => {
    const base = { tier: 'M' as const, prompt: 'hello', maxTokens: 16 };
    expect(estimateTokens({ ...base, system: 'x'.repeat(4000) }))
      .toBe(estimateTokens(base) + 1000);
  });
});

describe('token budget validation', () => {
  it('rejects a non-finite or negative token ceiling', () => {
    for (const limit of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      expect(() => new TokenBudget(limit)).toThrow(/invalid token limit/);
    }
  });

  it('rejects non-finite or negative reservations', () => {
    const budget = new TokenBudget(1000);
    expect(() => budget.reserve(Number.NaN)).toThrow(/invalid token estimate/);
    expect(() => budget.reserve(-10)).toThrow(/invalid token estimate/);
    expect(() => budget.release(Number.NaN)).toThrow(/invalid token estimate/);
    expect(() => budget.reconcile(10, Number.NaN)).toThrow(/invalid token usage/);
  });

  it('returns a released reservation so a failed attempt does not consume headroom', () => {
    const budget = new TokenBudget(100);
    budget.reserve(80);
    budget.release(80);
    budget.reserve(80); // would throw if the first reservation had leaked
    expect(() => budget.reserve(80)).toThrow(/token budget exceeded/);
  });

  it('settles a reservation on reconcile and leaves nothing reserved', () => {
    const budget = new TokenBudget(100);
    budget.reserve(80);
    budget.reconcile(80, 50);
    expect(budget.reservedTokens).toBe(0);
    expect(budget.spentTokens).toBe(50);
    budget.reserve(50);
    expect(budget.reservedTokens).toBe(50);
  });
});

describe('route budget validation', () => {
  it('does not let later changes to the supplied configuration disable a validated cap', () => {
    const route = 'openai|fixture' as const;
    const config: Partial<Record<typeof route, number>> = { [route]: 1 };
    const budget = new ProviderCostCaps(config);
    delete config[route];
    expect(() => budget.reserve(route, 2)).toThrow(/cost cap exceeded/);
  });

  it('does not let an invalid release corrupt the reserved amount and bypass the cap', () => {
    const route = 'openai|fixture' as const;
    const budget = new ProviderCostCaps({ [route]: 1 });
    budget.reserve(route, 0.75);
    for (const amount of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      expect(() => budget.release(route, amount)).toThrow(/invalid cost estimate/);
    }
    expect(() => budget.reserve(route, 0.5)).toThrow(/cost cap exceeded/);
    budget.release(route, 0.75);
    expect(() => budget.reserve(route, 1)).not.toThrow();
  });
});
