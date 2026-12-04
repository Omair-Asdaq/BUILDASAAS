import type { OperationsInput, OperationsPlan, Phase7Result } from './types.js';
import { DEFAULT_CONTINUE_AS_NEW, deterministicOperations, operationsGate, runbooks } from './analyst.js';
import type { OperationsAnalyst, OperationsArtifacts } from './analyst.js';

export { DEFAULT_CONTINUE_AS_NEW, operationsGate };
export type { OperationsAnalyst, OperationsArtifacts };

/**
 * Phase 7 pipeline. With no analyst it reproduces the deterministic plan exactly and its gate passes
 * by construction. With one, the gate is computed over what the analyst returned, and can fail.
 */
export class OperationsPipeline {
  private readonly analyst: OperationsAnalyst | undefined;

  constructor(options: { analyst?: OperationsAnalyst } = {}) {
    this.analyst = options.analyst;
  }

  async run(input: OperationsInput): Promise<Phase7Result> {
    const artifacts =
      this.analyst === undefined
        ? deterministicOperations(input)
        : await this.analyst(input);

    const plan: OperationsPlan = {
      productId: input.productId,
      staging: artifacts.staging,
      migrations: artifacts.migrations,
      release: artifacts.release,
      healthChecks: artifacts.healthChecks,
      monitoring: artifacts.monitoring,
      // The analytics plan and the runbook prose are not read by the gate; they stay generated.
      analytics: {
        dashboards: ['activation', 'retention', 'conversion', 'churn', 'revenue', 'unit-economics'],
        events: ['signup', 'first_export', 'export_failed', 'upgrade'],
      },
      anomalyRules: artifacts.anomalyRules,
      autoMitigations: artifacts.autoMitigations,
      runbooks: runbooks(),
      continueAsNewIterations: DEFAULT_CONTINUE_AS_NEW,
    };

    return { plan, gate: operationsGate(plan) };
  }
}
