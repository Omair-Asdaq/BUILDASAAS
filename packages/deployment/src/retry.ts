import type { DeploymentProvider } from './provider.js';

/**
 * The operations a deployment performs. Named so the retry policy is a table rather than a habit.
 */
export const DEPLOYMENT_OPERATIONS = ['observe', 'health', 'deploy', 'rollback'] as const;
export type DeploymentOperation = (typeof DEPLOYMENT_OPERATIONS)[number];

export type RetryClass =
  /** Re-running changes nothing: a read. Safe to retry whenever. */
  | 'retryable'
  /** Re-running cannot duplicate the effect, so repetition is harmless. */
  | 'idempotent'
  /**
   * Re-running may duplicate the effect, or the previous attempt's outcome is unknown. Must be
   * reconciled before another attempt, never blindly retried.
   */
  | 'requires-reconciliation';

/**
 * Phase 10's answer, as one function instead of retries sprinkled through the code.
 *
 * The reason this matters: a queue retry (three attempts with exponential backoff, already configured
 * on the `run` job) re-delivers a *stage*, and a stage whose body deploys is a state-changing
 * operation. Classifying it here is what stops "the connection dropped" being read as "the deployment
 * did not happen".
 */
export function retryClassOf(
  operation: DeploymentOperation,
  provider: Pick<DeploymentProvider, 'capabilities'>,
): RetryClass {
  switch (operation) {
    case 'observe':
    case 'health':
      // Reads. They answer a question; asking twice costs nothing and changes nothing.
      return 'retryable';
    case 'deploy':
      // A provider that declares its deploy idempotent for the same target and release may be
      // re-asked. Any other provider leaves the outcome unknown, so reconciliation comes first.
      return provider.capabilities().idempotentDeploy ? 'idempotent' : 'requires-reconciliation';
    case 'rollback': {
      // Rollback shapes differ (traffic switch vs re-applying an artifact), and the subsystem will not
      // assume either is repeatable without the provider saying so. Conservative by default.
      const capabilities = provider.capabilities();
      return capabilities.rollback === 'traffic-switch' && capabilities.idempotentDeploy
        ? 'idempotent'
        : 'requires-reconciliation';
    }
  }
}
