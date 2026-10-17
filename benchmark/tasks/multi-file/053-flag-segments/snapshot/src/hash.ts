/** FNV-1a, 32 bits, over the string's UTF-16 code units. */
export function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export const BUCKETS = 10_000;

/** A user's place in a rollout, 0 to 9999: stable for a salt and a user, and unrelated across salts. */
export function bucketOf(salt: string, userKey: string): number {
  return fnv1a(`${salt}:${userKey}`) % BUCKETS;
}
