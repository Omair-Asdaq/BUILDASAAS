import { describe, expect, it } from 'vitest';
import {
  TokenBudget,
  assertSafeOutboundUrl,
  estimateTokens,
  guardedTransport,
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

  it('rejects a non-positive or non-finite guard timeout up front', () => {
    expect(() => guardedTransport({ timeoutMs: 0 })).toThrow(/timeoutMs/);
    expect(() => guardedTransport({ timeoutMs: Number.NaN })).toThrow(/timeoutMs/);
  });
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
});

describe('token budget validation', () => {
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
