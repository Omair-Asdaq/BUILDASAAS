export interface ErrorReport {
  message: string;
  stack: string | null;
  context: Record<string, unknown>;
  user: Record<string, unknown> | null;
}

/** The payload sent to the error tracker for one error. */
export function buildErrorReport(
  error: Error,
  context: Record<string, unknown>,
  user: Record<string, unknown> | null = null,
): ErrorReport {
  return {
    message: error.message,
    stack: error.stack ?? null,
    context: { ...context },
    user: user === null ? null : { ...user },
  };
}
