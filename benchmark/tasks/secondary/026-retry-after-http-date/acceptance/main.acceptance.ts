// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { nextDelayMs } from '../snapshot/src/policy.js';
import { MAX_RETRY_DELAY_MS, retryAfterMs } from '../snapshot/src/retry-after.js';

const now = Date.UTC(2026, 9, 21, 7, 28, 0);

describe('Retry-After', () => {
  it('reads delay-seconds, trimmed', () => {
    expect(retryAfterMs('120', now)).toBe(120_000);
    expect(retryAfterMs('  5 ', now)).toBe(5000);
    expect(retryAfterMs('0', now)).toBe(0);
    expect(retryAfterMs('   ', now)).toBeNull();
  });

  it('reads an IMF-fixdate as a moment', () => {
    expect(retryAfterMs('Wed, 21 Oct 2026 07:28:30 GMT', now)).toBe(30_000);
    expect(retryAfterMs('Wed, 21 Oct 2026 07:00:00 GMT', now)).toBe(0);
  });

  it('caps every hint', () => {
    expect(retryAfterMs('99999', now)).toBe(MAX_RETRY_DELAY_MS);
    expect(retryAfterMs('Sat, 21 Nov 2026 07:28:00 GMT', now)).toBe(MAX_RETRY_DELAY_MS);
  });

  it('gives no hint for anything else', () => {
    for (const header of ['-1', '1.5', '10s', 'soon', '2026-10-21T07:28:30Z', 'Wed, 21 Oct 2026 07:28:30 PST']) {
      expect(retryAfterMs(header, now)).toBeNull();
    }
  });

  it('makes the policy wait for a date and fall back for garbage', () => {
    expect(nextDelayMs(503, 'Wed, 21 Oct 2026 07:28:30 GMT', 0, now)).toBe(30_000);
    expect(nextDelayMs(429, '-1', 2, now)).toBe(2000);
    expect(nextDelayMs(503, 'soon', 0, now)).toBe(500);
  });
});
