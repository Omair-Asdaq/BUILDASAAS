/**
 * A readable reason from an unknown thrown value.
 *
 * `pg` reports a failed connection as an `AggregateError` whose own `message` is empty — the detail
 * lives in `errors[]`. Reporting `error.message` therefore printed *nothing* when the database was
 * unreachable, so a correctly fail-closed boot explained nothing at all (audit F6).
 */
export function describeError(error: unknown): string {
  if (error instanceof AggregateError) {
    const inner = error.errors.map((entry) => describeError(entry)).filter((message) => message !== '');
    if (inner.length > 0) {
      return inner.join('; ');
    }
  }
  if (error instanceof Error && error.message.trim() !== '') {
    return error.message;
  }
  return String(error);
}
