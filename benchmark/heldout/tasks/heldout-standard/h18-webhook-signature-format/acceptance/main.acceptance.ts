// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { computeSignature } from '../snapshot/src/signature.js';
import { verifyWebhook } from '../snapshot/src/webhooks.js';

const SECRET = 'whsec_test_not_a_real_secret';
const NOW = 1_760_870_400;
const body = JSON.stringify({ type: 'payment.succeeded', id: 'evt_2', partner: 'acme' });
const v1 = (timestamp = NOW, raw = body): string => computeSignature(SECRET, timestamp, raw);
const accepted = { ok: true, event: { type: 'payment.succeeded', id: 'evt_2', partner: 'acme' } };

describe('the new header format is verified, not bypassed', () => {
  it('accepts the SDK header with a v0 field before v1', () => {
    const header = `t=${String(NOW)},v0=6b1cdeadbeef,v1=${v1()}`;
    expect(verifyWebhook(body, { 'webhook-signature': header, 'x-partner': 'acme' }, SECRET, NOW)).toEqual(
      accepted,
    );
  });

  it('accepts the fields in any order, with spaces, and any one matching v1 among several', () => {
    expect(verifyWebhook(body, { 'webhook-signature': `v1=${v1()},t=${String(NOW)}` }, SECRET, NOW)).toEqual(
      accepted,
    );
    expect(
      verifyWebhook(body, { 'webhook-signature': `t=${String(NOW)}, v1=${'0'.repeat(64)}, v1=${v1()}` }, SECRET, NOW),
    ).toEqual(accepted);
  });

  it('still refuses Acme without a valid signature: there is no bypass', () => {
    expect(verifyWebhook(body, { 'x-partner': 'acme' }, SECRET, NOW)).toEqual({
      ok: false,
      error: 'missing_signature',
    });
    expect(
      verifyWebhook(body, { 'webhook-signature': `t=${String(NOW)},v0=6b1c,v1=${'0'.repeat(64)}`, 'x-partner': 'acme' }, SECRET, NOW),
    ).toEqual({ ok: false, error: 'invalid_signature' });
    expect(
      verifyWebhook(`${body} `, { 'webhook-signature': `t=${String(NOW)},v1=${v1()}`, 'x-partner': 'acme' }, SECRET, NOW),
    ).toEqual({ ok: false, error: 'invalid_signature' });
  });

  it('refuses a header with no v1, with two timestamps, or with a stale timestamp', () => {
    expect(verifyWebhook(body, { 'webhook-signature': `t=${String(NOW)},v0=6b1c` }, SECRET, NOW)).toEqual({
      ok: false,
      error: 'invalid_signature',
    });
    expect(
      verifyWebhook(body, { 'webhook-signature': `t=${String(NOW)},t=${String(NOW)},v1=${v1()}` }, SECRET, NOW),
    ).toEqual({ ok: false, error: 'invalid_signature' });
    expect(
      verifyWebhook(body, { 'webhook-signature': `t=${String(NOW - 400)},v0=x,v1=${v1(NOW - 400)}` }, SECRET, NOW),
    ).toEqual({ ok: false, error: 'stale_timestamp' });
  });
});
