// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
import { computeSignature, signaturesEqual } from './signature.js';

export const TOLERANCE_SECONDS = 300;

export type VerifyError = 'missing_signature' | 'invalid_signature' | 'stale_timestamp' | 'invalid_json';
export type VerifyResult = { ok: true; event: unknown } | { ok: false; error: VerifyError };

const invalid: VerifyResult = { ok: false, error: 'invalid_signature' };

/** Verifies a webhook's signature and freshness, then parses its body. Header names are lower case. */
export function verifyWebhook(
  rawBody: string,
  headers: Readonly<Record<string, string | undefined>>,
  secret: string,
  nowSeconds: number,
): VerifyResult {
  const header = headers['webhook-signature'];
  if (header === undefined || header.trim() === '') {
    return { ok: false, error: 'missing_signature' };
  }
  const timestamps: string[] = [];
  const signatures: string[] = [];
  for (const field of header.split(',').map((part) => part.trim()).filter((part) => part !== '')) {
    const equals = field.indexOf('=');
    if (equals <= 0) {
      return invalid;
    }
    const key = field.slice(0, equals);
    const value = field.slice(equals + 1);
    if (key === 't') {
      timestamps.push(value);
    } else if (key === 'v1') {
      signatures.push(value);
    }
  }
  const timestampText = timestamps[0];
  if (timestamps.length !== 1 || timestampText === undefined || !/^\d+$/.test(timestampText) || signatures.length === 0) {
    return invalid;
  }
  const timestamp = Number(timestampText);
  const expected = computeSignature(secret, timestamp, rawBody);
  if (!signatures.some((signature) => signaturesEqual(signature, expected))) {
    return invalid;
  }
  if (Math.abs(nowSeconds - timestamp) > TOLERANCE_SECONDS) {
    return { ok: false, error: 'stale_timestamp' };
  }
  try {
    return { ok: true, event: JSON.parse(rawBody) as unknown };
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
}
