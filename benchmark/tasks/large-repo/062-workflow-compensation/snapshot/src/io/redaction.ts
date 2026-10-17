import type { JsonValue } from '../json.js';

const SECRET = /pass(word)?|secret|token|api[-_]?key|authorization|card[-_]?number|cvv/i;

export const REDACTED = '[redacted]';

/**
 * A copy of a value with every field whose name looks secret replaced by `[redacted]`, at any depth. What the
 * API and the console show; what the store keeps is never redacted.
 */
export function redact(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(redact);
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, JsonValue> = {};
    for (const [key, child] of Object.entries(value)) {
      out[key] = SECRET.test(key) ? REDACTED : redact(child);
    }
    return out;
  }
  return value;
}

/** Whether a value has any field `redact` would hide. */
export function hasSecrets(value: JsonValue): boolean {
  if (Array.isArray(value)) {
    return value.some(hasSecrets);
  }
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).some(([key, child]) => SECRET.test(key) || hasSecrets(child));
  }
  return false;
}
