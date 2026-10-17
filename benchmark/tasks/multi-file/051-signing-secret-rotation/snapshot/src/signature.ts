import { WebhookError } from './errors.js';
import { hmacSha256Hex } from './sha256.js';

export const SIGNATURE_HEADER = 'Webhook-Signature';

/** How far a delivery's time may be from the receiver's clock. */
export const DEFAULT_TOLERANCE_MS = 5 * 60_000;

/** The hex HMAC-SHA256 of `<seconds>.<body>` under the secret. */
export function signPayload(secret: string, timestamp: number, body: string): string {
  return hmacSha256Hex(secret, `${String(timestamp)}.${body}`);
}

/** `t=1773478800,v1=5257a8…`: the time in seconds, then the signature. */
export function signatureHeader(secret: string, timestamp: number, body: string): string {
  return `t=${String(timestamp)},v1=${signPayload(secret, timestamp, body)}`;
}

export interface ParsedSignature {
  readonly timestamp: number;
  readonly signature: string;
}

function malformed(why: string): WebhookError {
  return new WebhookError('malformed_header', `the signature header is malformed: ${why}`);
}

/** Reads `t=…,v1=…`. Schemes other than `v1` are ignored. */
export function parseSignatureHeader(header: string): ParsedSignature {
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq <= 0) {
      throw malformed(`'${part}' is not key=value`);
    }
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === 't') {
      if (timestamp !== null || !/^\d+$/.test(value)) {
        throw malformed('it needs one t, in whole seconds');
      }
      timestamp = Number(value);
    } else if (key === 'v1') {
      if (!/^[0-9a-f]{64}$/.test(value)) {
        throw malformed('a v1 signature is 64 hex digits');
      }
      signatures.push(value);
    }
  }
  if (timestamp === null) {
    throw malformed('it has no t');
  }
  const [signature] = signatures;
  if (signature === undefined || signatures.length > 1) {
    throw malformed('it needs exactly one v1');
  }
  return { timestamp, signature };
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) {
    difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return difference === 0;
}

/** For receivers: throws unless `header` signs `body` under `secret`, within `toleranceMs` of `now`. */
export function verifySignature(
  header: string,
  body: string,
  secret: string,
  now: number,
  toleranceMs = DEFAULT_TOLERANCE_MS,
): void {
  const parsed = parseSignatureHeader(header);
  if (Math.abs(now - parsed.timestamp * 1000) > toleranceMs) {
    throw new WebhookError('timestamp_out_of_range', `the delivery was signed at ${String(parsed.timestamp)}, too far from now`);
  }
  if (!constantTimeEqual(parsed.signature, signPayload(secret, parsed.timestamp, body))) {
    throw new WebhookError('signature_mismatch', 'the signature does not match the body under this secret');
  }
}
