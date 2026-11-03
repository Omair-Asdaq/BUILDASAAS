/**
 * The worker half of the single-operator project allowlist.
 *
 * The API refuses a submission for a project the authenticated operator does not own; the worker
 * refuses the same run before any stage is authorized or claimed. That second check is deliberate: a
 * queue payload or a run row edited after submission is still refused, so the API is not the only
 * place the boundary exists.
 */

/** Trimmed, non-empty, de-duplicated project ids from a comma-separated environment value. */
export function parseProjectIds(spec: string | undefined): string[] {
  return [
    ...new Set(
      (spec ?? '')
        .split(',')
        .map((project) => project.trim())
        .filter((project) => project !== ''),
    ),
  ];
}

/**
 * The `RunExecutorDeps.authorizeProject` implementation for a configured allowlist. An unscoped run is
 * refused when ownership is configured: a run with no product cannot be shown to belong to the operator.
 */
export function projectAuthorizer(
  allowed: readonly string[],
): (input: { actor: string; productId: string | undefined }) => boolean {
  const owned = new Set(allowed);
  return ({ productId }) => productId !== undefined && owned.has(productId);
}
