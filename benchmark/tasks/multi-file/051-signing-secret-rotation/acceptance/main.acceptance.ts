// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { DAY, HOUR, MINUTE, ManualClock } from '../snapshot/src/clock.js';
import { WebhookError } from '../snapshot/src/errors.js';
import { SequenceSecrets } from '../snapshot/src/secrets.js';
import { WebhookService } from '../snapshot/src/service.js';
import { parseSignatureHeader, signPayload, verifySignature } from '../snapshot/src/signature.js';
import { ScriptedTransport } from '../snapshot/src/transport.js';

const T0 = Date.UTC(2026, 2, 14, 9);
const TS = Math.floor(T0 / 1000);
const URL_A = 'https://a.example/hooks';

type Rotating = WebhookService & {
  rotateSecret(endpointId: string, overlapMs?: number): unknown;
  endSecretOverlap(endpointId: string): unknown;
  signingSecrets(endpointId: string): string[];
};

const verify = verifySignature as unknown as (
  header: string,
  body: string,
  secrets: string | readonly string[],
  now: number,
) => void;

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

function setup(): { clock: ManualClock; transport: ScriptedTransport; service: Rotating } {
  const clock = new ManualClock(T0);
  const transport = new ScriptedTransport();
  const service = new WebhookService({ clock, transport, secrets: new SequenceSecrets() }) as Rotating;
  return { clock, transport, service };
}

function signatureCount(header: string | undefined): number {
  return (header ?? '').split(',').filter((part) => part.startsWith('v1=')).length;
}

describe('rotating a secret', () => {
  it('signs each delivery with the new secret and the old one, new first', () => {
    const { service, transport } = setup();
    const endpoint = service.register(URL_A, ['invoice.paid']);
    const old = endpoint.secret;
    service.rotateSecret(endpoint.id);
    const current = service.endpoint(endpoint.id).secret;
    expect(current).not.toBe(old);
    expect(service.signingSecrets(endpoint.id)).toEqual([current, old]);
    service.publish('invoice.paid', { invoice: 'in_1' });
    const [request] = transport.requests;
    const header = request?.headers['Webhook-Signature'] ?? '';
    const body = request?.body ?? '';
    expect(header).toBe(`t=${String(TS)},v1=${signPayload(current, TS, body)},v1=${signPayload(old, TS, body)}`);
    verify(header, body, old, T0);
    verify(header, body, current, T0);
    expect(refusal(() => verify(header, body, 'whsec_other', T0))).toBe('signature_mismatch');
  });

  it('signs every retry with the secrets valid at that attempt, and stops at the end of the overlap', () => {
    const { service, transport, clock } = setup();
    const endpoint = service.register(URL_A, ['invoice.paid']);
    const old = endpoint.secret;
    transport.respond(URL_A, 503, 503, 503);
    service.publish('invoice.paid', {});
    service.rotateSecret(endpoint.id, HOUR);
    const current = service.endpoint(endpoint.id).secret;
    clock.advance(MINUTE);
    service.runDue();
    clock.advance(54 * MINUTE);
    service.runDue();
    expect(service.signingSecrets(endpoint.id)).toEqual([current, old]);
    clock.advance(5 * MINUTE - 1);
    expect(service.signingSecrets(endpoint.id)).toEqual([current, old]);
    clock.advance(1);
    expect(service.signingSecrets(endpoint.id)).toEqual([current]);
    clock.advance(25 * MINUTE);
    service.runDue();
    const [delivery] = service.deliveries(endpoint.id);
    expect(delivery?.attempts.map((attempt) => [attempt.status, signatureCount(attempt.headers['Webhook-Signature'])])).toEqual([
      [503, 1],
      [503, 2],
      [503, 2],
      [200, 1],
    ]);
    const last = delivery?.attempts.at(-1);
    const header = last?.headers['Webhook-Signature'] ?? '';
    verify(header, delivery?.body ?? '', current, last?.at ?? 0);
    expect(refusal(() => verify(header, delivery?.body ?? '', old, last?.at ?? 0))).toBe('signature_mismatch');
  });

  it('is refused while a previous secret is valid, and can end the overlap early', () => {
    const { service, clock } = setup();
    const endpoint = service.register(URL_A, ['invoice.paid']);
    const first = endpoint.secret;
    service.rotateSecret(endpoint.id, HOUR);
    const second = service.endpoint(endpoint.id).secret;
    expect(refusal(() => service.rotateSecret(endpoint.id, HOUR))).toBe('rotation_in_progress');
    expect(service.endpoint(endpoint.id).secret).toBe(second);
    expect(service.signingSecrets(endpoint.id)).toEqual([second, first]);
    service.endSecretOverlap(endpoint.id);
    expect(service.signingSecrets(endpoint.id)).toEqual([second]);
    expect(refusal(() => service.endSecretOverlap(endpoint.id))).toBe('no_rotation');
    service.rotateSecret(endpoint.id, 0);
    const third = service.endpoint(endpoint.id).secret;
    expect(third).not.toBe(second);
    expect(service.signingSecrets(endpoint.id)).toEqual([third]);
    expect(refusal(() => service.endSecretOverlap(endpoint.id))).toBe('no_rotation');
    service.rotateSecret(endpoint.id, HOUR);
    clock.advance(HOUR);
    expect(refusal(() => service.endSecretOverlap(endpoint.id))).toBe('no_rotation');
    service.rotateSecret(endpoint.id, HOUR);
    expect(service.signingSecrets(endpoint.id)).toHaveLength(2);
    expect(refusal(() => service.rotateSecret('ep_404'))).toBe('unknown_endpoint');
    expect(refusal(() => service.endSecretOverlap('ep_404'))).toBe('unknown_endpoint');
  });

  it('takes an overlap of a whole number of milliseconds up to 7 days', () => {
    const { service, clock } = setup();
    const endpoint = service.register(URL_A, ['invoice.paid']);
    for (const overlap of [-1, 1.5, 7 * DAY + 1, Number.NaN]) {
      expect(refusal(() => service.rotateSecret(endpoint.id, overlap))).toBe('invalid_overlap');
    }
    expect(service.endpoint(endpoint.id).secret).toBe(endpoint.secret);
    service.rotateSecret(endpoint.id, 7 * DAY);
    clock.advance(7 * DAY - 1);
    expect(service.signingSecrets(endpoint.id)).toHaveLength(2);
    clock.advance(1);
    expect(service.signingSecrets(endpoint.id)).toHaveLength(1);
  });

  it('keeps the old secret for a day by default, and works on a disabled endpoint', () => {
    const { service, clock } = setup();
    const endpoint = service.register(URL_A, ['invoice.paid']);
    service.disable(endpoint.id, 'maintenance');
    service.rotateSecret(endpoint.id);
    clock.advance(DAY - 1);
    expect(service.signingSecrets(endpoint.id)).toHaveLength(2);
    clock.advance(1);
    expect(service.signingSecrets(endpoint.id)).toEqual([service.endpoint(endpoint.id).secret]);
  });
});

describe('receivers', () => {
  it('parse every v1 and pass when any matches any of their secrets', () => {
    const body = '{"id":"evt_1"}';
    const fresh = signPayload('s_new', TS, body);
    const old = signPayload('s_old', TS, body);
    const header = `t=${String(TS)},v1=${fresh},v1=${old}`;
    expect(parseSignatureHeader(header)).toMatchObject({ timestamp: TS, signature: fresh, signatures: [fresh, old] });
    expect(parseSignatureHeader(`t=${String(TS)},v1=${old}`)).toMatchObject({ signature: old, signatures: [old] });
    verify(header, body, 's_old', T0);
    verify(header, body, ['s_other', 's_old'], T0);
    expect(refusal(() => verify(header, body, ['s_other'], T0))).toBe('signature_mismatch');
    expect(refusal(() => verify(header, body, [], T0))).toBe('signature_mismatch');
    expect(refusal(() => verify(header, body, 's_new', T0 + 5 * MINUTE + 1))).toBe('timestamp_out_of_range');
    expect(refusal(() => verify(`t=${String(TS)},v1=${fresh},v1=nothex`, body, 's_new', T0))).toBe('malformed_header');
  });
});

describe('the audit log', () => {
  it('records rotations and early ends, and never a secret', () => {
    const { service, clock } = setup();
    const endpoint = service.register(URL_A, ['invoice.paid']);
    service.rotateSecret(endpoint.id, HOUR);
    clock.advance(MINUTE);
    service.endSecretOverlap(endpoint.id);
    service.rotateSecret(endpoint.id, 0);
    expect(refusal(() => service.endSecretOverlap(endpoint.id))).toBe('no_rotation');
    service.rotateSecret(endpoint.id);
    expect(service.audit.list(endpoint.id).map((entry) => [entry.type, entry.at - T0, entry.detail])).toEqual([
      ['endpoint_registered', 0, URL_A],
      ['secret_rotated', 0, 'previous secret valid until 2026-03-14T10:00:00.000Z'],
      ['secret_overlap_ended', MINUTE, 'previous secret revoked'],
      ['secret_rotated', MINUTE, 'previous secret revoked'],
      ['secret_rotated', MINUTE, 'previous secret valid until 2026-03-15T09:01:00.000Z'],
    ]);
    const text = JSON.stringify(service.audit.list()) + service.audit.render();
    for (const secret of ['whsec_test_1', 'whsec_test_2', 'whsec_test_3', 'whsec_test_4']) {
      expect(text).not.toContain(secret);
    }
  });
});

describe('what already held still holds', () => {
  it('signs with one secret when nothing was rotated', () => {
    const { service, transport } = setup();
    const endpoint = service.register(URL_A, ['*']);
    service.publish('invoice.paid', { n: 1 });
    const [request] = transport.requests;
    const header = request?.headers['Webhook-Signature'] ?? '';
    expect(signatureCount(header)).toBe(1);
    verifySignature(header, request?.body ?? '', endpoint.secret, T0);
    expect(parseSignatureHeader(header).signature).toBe(signPayload(endpoint.secret, TS, request?.body ?? ''));
    expect(service.deliveries(endpoint.id).map((delivery) => delivery.status)).toEqual(['delivered']);
  });
});
