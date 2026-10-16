import { describe, expect, it } from 'vitest';

import { nextDelayMs } from './policy.js';
import { retryAfterMs } from './retry-after.js';

const now = Date.UTC(2026, 9, 21, 7, 0, 0);

describe('retry policy', () => {
  it('reads delay-seconds', () => {
    expect(retryAfterMs('5', now)).toBe(5000);
    expect(retryAfterMs(null, now)).toBeNull();
  });

  it('backs off when the server gives no hint', () => {
    expect(nextDelayMs(503, null, 0, now)).toBe(500);
    expect(nextDelayMs(503, null, 3, now)).toBe(4000);
  });

  it('gives up on a client error and after the last attempt', () => {
    expect(nextDelayMs(404, '5', 0, now)).toBeNull();
    expect(nextDelayMs(503, null, 5, now)).toBeNull();
  });
});
