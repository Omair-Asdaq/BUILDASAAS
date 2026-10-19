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
  const [timestampField, signatureField] = header.split(',');
  if (timestampField?.startsWith('t=') !== true || signatureField?.startsWith('v1=') !== true) {
    return invalid;
  }
  const timestampText = timestampField.slice(2);
  if (!/^\d+$/.test(timestampText)) {
    return invalid;
  }
  const timestamp = Number(timestampText);
  if (!signaturesEqual(signatureField.slice(3), computeSignature(secret, timestamp, rawBody))) {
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
