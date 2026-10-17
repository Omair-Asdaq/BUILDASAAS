import { describe, expect, it } from 'vitest';

import { DAY, HOUR, MINUTE, ManualClock } from './clock.js';
import { WebhookError } from './errors.js';
import { describeSchedule } from './retry.js';
import { SequenceSecrets, maskSecret } from './secrets.js';
import { WebhookService } from './service.js';
import { hmacSha256Hex, sha256Hex, utf8 } from './sha256.js';
import { parseSignatureHeader, signPayload, verifySignature } from './signature.js';
import { ScriptedTransport } from './transport.js';

const T0 = Date.UTC(2026, 2, 14, 9);
const TS = Math.floor(T0 / 1000);
const URL_A = 'https://a.example/hooks';
const URL_B = 'https://b.example/hooks';

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof WebhookError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected a WebhookError');
}

function setup(): { clock: ManualClock; transport: ScriptedTransport; service: WebhookService } {
  const clock = new ManualClock(T0);
  const transport = new ScriptedTransport();
  return { clock, transport, service: new WebhookService({ clock, transport, secrets: new SequenceSecrets() }) };
}

describe('signing primitives', () => {
  it('hash with SHA-256 and HMAC-SHA256', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
    expect(hmacSha256Hex('key', 'The quick brown fox jumps over the lazy dog')).toBe(
      'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8',
    );
    expect(hmacSha256Hex('k'.repeat(100), 'msg')).toBe('bd56a1782c2830e8abc6ed866a57a1230661e650b84c62f7ee3accc5fa5af491');
  });

  it('encode text as UTF-8', () => {
    expect(utf8('aé€😀')).toEqual([0x61, 0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80]);
    expect(sha256Hex('aé€😀')).toBe('730aa6be2ae229d36b38e7e0108a448cf38b72b4ee345a37ca3aeb046588b1cb');
  });

  it('mask a secret', () => {
    expect(maskSecret('whsec_test_12')).toBe('whsec_…t_12');
    expect(maskSecret('short')).toBe('…');
  });
});

describe('endpoints', () => {
  it('register https endpoints for event types, each with its own secret', () => {
    const { service } = setup();
    const a = service.register(URL_A, ['invoice.paid', 'invoice.paid', 'customer.created']);
    const b = service.register(URL_B, ['*']);
    expect(a).toMatchObject({ id: 'ep_1', eventTypes: ['invoice.paid', 'customer.created'], secret: 'whsec_test_1' });
    expect(b).toMatchObject({ id: 'ep_2', eventTypes: ['*'], secret: 'whsec_test_2', enabled: true });
    expect(refusal(() => service.register('http://a.example/hooks', ['*']))).toBe('invalid_url');
    expect(refusal(() => service.register(URL_A, []))).toBe('invalid_event_type');
    expect(refusal(() => service.register(URL_A, ['Invoice']))).toBe('invalid_event_type');
    expect(refusal(() => service.endpoint('ep_9'))).toBe('unknown_endpoint');
  });

  it('deliver to every enabled endpoint that receives the type', () => {
    const { service } = setup();
    const a = service.register(URL_A, ['invoice.paid']);
    const b = service.register(URL_B, ['*']);
    expect(service.publish('customer.created', {}).map((delivery) => delivery.endpointId)).toEqual([b.id]);
    service.disable(b.id, 'maintenance');
    expect(service.publish('invoice.paid', {}).map((delivery) => delivery.endpointId)).toEqual([a.id]);
    expect(refusal(() => service.publish('Bad', {}))).toBe('invalid_event_type');
  });
});

describe('delivery', () => {
  it('sends the event as JSON, signed with the endpoint secret', () => {
    const { service, transport } = setup();
    service.register(URL_A, ['invoice.paid']);
    service.publish('invoice.paid', { invoice: 'in_1', amount: 4200 });
    const [request] = transport.requests;
    expect(JSON.parse(request.body)).toEqual({
      id: 'evt_1',
      type: 'invoice.paid',
      created: TS,
      data: { invoice: 'in_1', amount: 4200 },
    });
    expect(request.headers).toMatchObject({
      'Content-Type': 'application/json',
      'Webhook-Id': 'dlv_1',
      'Webhook-Timestamp': String(TS),
      'Webhook-Signature': `t=${String(TS)},v1=${signPayload('whsec_test_1', TS, request.body)}`,
    });
    verifySignature(request.headers['Webhook-Signature'] ?? '', request.body, 'whsec_test_1', T0);
    expect(service.deliveryCounts()).toEqual({ pending: 0, delivered: 1, failed: 0 });
  });

  it('retries a server error on a schedule, then gives up', () => {
    const { service, transport, clock } = setup();
    service.register(URL_A, ['invoice.paid']);
    transport.respond(URL_A, 500, 500, 500, 500, 500, 500);
    service.publish('invoice.paid', {});
    clock.advance(MINUTE - 1);
    expect(service.runDue()).toEqual([]);
    clock.advance(1);
    service.runDue();
    for (const delay of [5 * MINUTE, 30 * MINUTE, 2 * HOUR, 8 * HOUR]) {
      clock.advance(delay);
      service.runDue();
    }
    const [delivery] = service.deliveries();
    expect(delivery.attempts.map((attempt) => (attempt.at - T0) / MINUTE)).toEqual([0, 1, 6, 36, 156, 636]);
    expect(delivery.status).toBe('failed');
    clock.advance(DAY);
    expect(service.runDue()).toEqual([]);
    expect(service.audit.list().at(-1)).toMatchObject({
      type: 'delivery_failed',
      detail: 'dlv_1 after 6 attempts, last status 500',
    });
    expect(describeSchedule()).toBe('1m, 5m, 30m, 2h, 8h');
  });

  it('does not retry a client error, but retries a timeout, a rate limit and no response', () => {
    const { service, transport, clock } = setup();
    const a = service.register(URL_A, ['invoice.paid']);
    const b = service.register(URL_B, ['invoice.paid']);
    transport.respond(URL_A, 404);
    transport.respond(URL_B, 429, 'network_error', 408);
    service.publish('invoice.paid', {});
    for (const delay of [MINUTE, 5 * MINUTE, 30 * MINUTE]) {
      clock.advance(delay);
      service.runDue();
    }
    const [toA] = service.deliveries(a.id);
    const [toB] = service.deliveries(b.id);
    expect([toA.status, toA.attempts.map((attempt) => attempt.status)]).toEqual(['failed', [404]]);
    expect([toB.status, toB.attempts.map((attempt) => attempt.status)]).toEqual(['delivered', [429, 0, 408, 200]]);
    expect(service.audit.list(a.id).at(-1)?.detail).toBe('dlv_1 after 1 attempts, last status 404');
  });

  it('fails a delivery whose endpoint was disabled before its retry', () => {
    const { service, transport, clock } = setup();
    const a = service.register(URL_A, ['invoice.paid']);
    transport.respond(URL_A, 503);
    service.publish('invoice.paid', {});
    service.disable(a.id, 'gone');
    clock.advance(MINUTE);
    service.runDue();
    expect(service.deliveries(a.id).map((delivery) => [delivery.status, delivery.attempts.length])).toEqual([['failed', 1]]);
    expect(transport.requests).toHaveLength(1);
    expect(service.audit.list(a.id).at(-1)?.detail).toBe('dlv_1 after 1 attempts, endpoint disabled');
  });
});

describe('receiving', () => {
  it('verifies a signature, refusing a wrong secret, a stale time and a malformed header', () => {
    const body = '{"id":"evt_1"}';
    const signature = signPayload('s1', TS, body);
    const header = `t=${String(TS)},v1=${signature}`;
    expect(parseSignatureHeader(header)).toMatchObject({ timestamp: TS, signature });
    verifySignature(header, body, 's1', T0 + 5 * MINUTE);
    verifySignature(`t=${String(TS)},v0=zz,v1=${signature}`, body, 's1', T0);
    expect(refusal(() => verifySignature(header, body, 's2', T0))).toBe('signature_mismatch');
    expect(refusal(() => verifySignature(header, `${body} `, 's1', T0))).toBe('signature_mismatch');
    expect(refusal(() => verifySignature(header, body, 's1', T0 + 5 * MINUTE + 1))).toBe('timestamp_out_of_range');
    expect(refusal(() => verifySignature(header, body, 's1', T0 - 5 * MINUTE - 1))).toBe('timestamp_out_of_range');
    for (const bad of [`v1=${signature}`, `t=abc,v1=${signature}`, `t=${String(TS)},v1=xyz`, `t=${String(TS)}`]) {
      expect(refusal(() => verifySignature(bad, body, 's1', T0))).toBe('malformed_header');
    }
  });
});

describe('audit', () => {
  it('records what happened to an endpoint', () => {
    const { service } = setup();
    const a = service.register(URL_A, ['invoice.paid']);
    service.disable(a.id, 'too many failures');
    service.enable(a.id);
    expect(service.audit.render(a.id).split('\n')).toEqual([
      `2026-03-14T09:00:00.000Z  ep_1  endpoint_registered  ${URL_A}`,
      '2026-03-14T09:00:00.000Z  ep_1  endpoint_disabled  too many failures',
      '2026-03-14T09:00:00.000Z  ep_1  endpoint_enabled',
    ]);
    expect(JSON.stringify(service.audit.list())).not.toContain('whsec_test_1');
  });
});
