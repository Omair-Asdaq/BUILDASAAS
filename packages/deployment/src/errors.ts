/**
 * The provider answered **no**.
 *
 * This distinction is the whole of Example 3. A provider that answered is evidence — the effect did
 * not happen, or it happened and was rejected — and may be reported as a failure. A provider that did
 * not answer (timeout, dropped connection, crash) is not evidence of anything, and reporting it as a
 * failure would be a claim the subsystem cannot support. Only the first is a `ProviderRejection`;
 * everything else is an indeterminate outcome that must be reconciled.
 */
export class ProviderRejection extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderRejection';
  }
}

/**
 * The request was refused before any provider effect: no authority, or preflight failed. Distinct from
 * a provider rejection because nothing was ever attempted, and distinct from a failure because the
 * environment was never touched.
 */
export class DeploymentRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeploymentRefused';
  }
}
