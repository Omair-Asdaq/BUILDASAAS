/** Keys that must never be assigned onto an object built from untrusted input. */
export const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Cap on text scanned by regexes, so a hostile megabyte cannot stall a scrubber. */
export const MAX_SCAN_CHARS = 20_000;

const SENSITIVE_KEY =
  /(secret|token|password|api[-_]?key|private[-_]?key|authorization|credential|cookie)/i;
const BEARER = /(bearer\s+)[\w.-]+/gi;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key);
}

/** Redacts credentials and PII from a single value. */
export function scrubValue(value: unknown): unknown {
  if (typeof value === 'string') {
    const text = value.length > MAX_SCAN_CHARS ? value.slice(0, MAX_SCAN_CHARS) : value;
    return text.replace(BEARER, '$1[redacted]').replace(EMAIL, '[redacted-email]');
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
