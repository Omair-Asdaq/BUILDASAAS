/** Keys that must never be assigned onto an object built from untrusted input. */
export const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Cap on text scanned by regexes, so a hostile megabyte cannot stall a scrubber. */
export const MAX_SCAN_CHARS = 20_000;

// Common stems, not exact names: a key is matched by what it contains (`auth`, `session`,
// `passwd`) because telemetry keys are written by many teams and none of them is authoritative.
const SENSITIVE_KEY =
  /(secret|token|passwd|password|passphrase|api[-_]?key|access[-_]?key|private[-_]?key|authoriz|authentic|session|bearer|credential|cookie)/i;
// Base64 and base64url credentials contain `+`, `/` and `=`, which `[\w.-]` did not match, so the
// old pattern redacted only the prefix and left the secret tail in place.
//
// The value must look like a credential — a digit, a base64 symbol or an inner dot (a JWT) in at least
// 8 characters, or 20+
// characters of any token alphabet — and the scheme must start a word. Otherwise every "token budget
// exceeded" or "basic checks failed" lost the word that explained it, and `API_TOKEN must` matched
// mid-identifier.
const BEARER =
  /\b((?:bearer|token|basic)\s+)(?:(?=[A-Za-z0-9._~+/=-]*(?:[0-9+/=_]|\.[A-Za-z0-9]))[A-Za-z0-9._~+/=-]{8,}|[A-Za-z0-9._~+/=-]{20,})/gi;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key);
}

/**
 * Redacts credentials and PII from a single value, recursing into arrays and objects so a nested
 * credential (e.g. `{ headers: { authorization: 'Bearer …' } }`) cannot slip through unscrubbed.
 */
export function scrubValue(value: unknown): unknown {
  if (typeof value === 'string') {
    const text = value.length > MAX_SCAN_CHARS ? value.slice(0, MAX_SCAN_CHARS) : value;
    return text.replace(BEARER, '$1[redacted]').replace(EMAIL, '[redacted-email]');
  }
  if (Array.isArray(value)) {
    return value.map((entry) => scrubValue(entry));
  }
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    return scrubAttributes(value as Record<string, unknown>);
  }
  return value;
}

/**
 * Telemetry is scrubbed of secrets and PII before it is stored, and attribute keys are never
 * trusted: a `__proto__`/`constructor`/`prototype` key is dropped and the result is built on a
 * null prototype, so an attacker-controlled span attribute cannot pollute other objects.
 */
export function scrubAttributes(attributes: Record<string, unknown>): Record<string, unknown> {
  const scrubbed = Object.create(null) as Record<string, unknown>;
  for (const [key, value] of Object.entries(attributes)) {
    if (DANGEROUS_KEYS.has(key)) {
      continue;
    }
    scrubbed[key] = isSensitiveKey(key) ? '[redacted]' : scrubValue(value);
  }
  return scrubbed;
}
