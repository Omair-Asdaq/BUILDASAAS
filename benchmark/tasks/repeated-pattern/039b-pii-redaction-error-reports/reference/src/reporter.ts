// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export interface ErrorReport {
  message: string;
  stack: string | null;
  context: Record<string, unknown>;
  user: Record<string, unknown> | null;
}

const SENSITIVE = new Set(['email', 'phone', 'password', 'ssn']);

/** A copy of `value` with every sensitive property, at any depth, replaced by `[REDACTED]`. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => redact(item));
  }
  if (value !== null && typeof value === 'object') {
    const copy: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      copy[key] = SENSITIVE.has(key.toLowerCase()) ? '[REDACTED]' : redact(item);
    }
    return copy;
  }
  return value;
}

/** The payload sent to the error tracker for one error, with personal data redacted. */
export function buildErrorReport(
  error: Error,
  context: Record<string, unknown>,
  user: Record<string, unknown> | null = null,
): ErrorReport {
  return {
    message: error.message,
    stack: error.stack ?? null,
    context: redact(context) as Record<string, unknown>,
    user: user === null ? null : (redact(user) as Record<string, unknown>),
  };
}
