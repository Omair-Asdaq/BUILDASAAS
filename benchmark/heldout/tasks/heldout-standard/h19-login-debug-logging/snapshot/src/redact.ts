const SECRET_KEY = /^(pass(word)?|token|session(token)?|secret|authorization|api[-_]?key)$/i;

/** A deep copy of `value` with every field whose name is a secret's replaced by `"[redacted]"`. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => redact(entry));
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
        key,
        SECRET_KEY.test(key) ? '[redacted]' : redact(entry),
      ]),
    );
  }
  return value;
}
