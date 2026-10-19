import { createHmac, timingSafeEqual } from 'node:crypto';

/** The current scheme (`v1`): HMAC-SHA256 of `"<timestamp>.<raw body>"`, hex. */
export function computeSignature(secret: string, timestamp: number, rawBody: string): string {
  return createHmac('sha256', secret).update(`${String(timestamp)}.${rawBody}`).digest('hex');
}

/** Constant-time comparison of two hex signatures. */
export function signaturesEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}
