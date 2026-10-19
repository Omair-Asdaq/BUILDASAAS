import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Every secret starts with this, so that secret scanners recognise one that leaked. */
export const SECRET_PREFIX = 'pat_';

export function newSecret(): string {
  return `${SECRET_PREFIX}${randomBytes(24).toString('base64url')}`;
}

/** The SHA-256 of a secret, as hex: what is stored in its place (SECURITY.md, rule 1). */
export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

/** Whether two hashes are the same, compared in constant time. */
export function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

/** The last four characters of a secret: all that is ever shown of it after the token is created. */
export function hintOf(secret: string): string {
  return secret.slice(-4);
}
