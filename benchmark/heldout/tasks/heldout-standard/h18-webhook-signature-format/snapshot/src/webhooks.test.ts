import { describe, expect, it } from 'vitest';

import { computeSignature } from './signature.js';
import { verifyWebhook } from './webhooks.js';

const SECRET = 'whsec_test_not_a_real_secret';
const NOW = 1_760_870_400;
const body = JSON.stringify({ type: 'payment.succeeded', id: 'evt_1' });
const signed = (timestamp = NOW, raw = body): string =>
  `t=${String(timestamp)},v1=${computeSignature(SECRET, timestamp, raw)}`;

describe('verifyWebhook', () => {
  it('accepts a signed, fresh webhook and parses it', () => {
    expect(verifyWebhook(body, { 'webhook-signature': signed() }, SECRET, NOW + 10)).toEqual({
      ok: true,
      event: { type: 'payment.succeeded', id: 'evt_1' },
    });
  });

  it('refuses a tampered body and a missing header', () => {
    expect(verifyWebhook(`${body} `, { 'webhook-signature': signed() }, SECRET, NOW)).toEqual({
      ok: false,
      error: 'invalid_signature',
    });
    expect(verifyWebhook(body, {}, SECRET, NOW)).toEqual({ ok: false, error: 'missing_signature' });
  });

  it('refuses a stale timestamp', () => {
    expect(verifyWebhook(body, { 'webhook-signature': signed(NOW - 301) }, SECRET, NOW)).toEqual({
      ok: false,
      error: 'stale_timestamp',
    });
  });
});
