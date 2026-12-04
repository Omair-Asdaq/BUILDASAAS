import type { ImplementationInput, ImplementationPlan, Phase5Result } from './types.js';
import {
  SCREEN_STATES,
  deterministicImplementation,
  docsMatchCode,
  iacAppliesInSandbox,
  implementationGate,
  installIsReproducible,
  migrations,
  opsScripts,
  repoPlan,
} from './analyst.js';
import type { ImplementationAnalyst, ImplementationArtifacts } from './analyst.js';

export { SCREEN_STATES, docsMatchCode, iacAppliesInSandbox, installIsReproducible };
export type { ImplementationAnalyst, ImplementationArtifacts };

/**
 * Phase 5 pipeline. With no analyst it reproduces the deterministic plan exactly and its gate passes
 * by construction. With one, the gate is computed over what the analyst returned, and can fail.
 */
export class ImplementationPipeline {
  private readonly analyst: ImplementationAnalyst | undefined;

  constructor(options: { analyst?: ImplementationAnalyst } = {}) {
    this.analyst = options.analyst;
  }

  async run(input: ImplementationInput): Promise<Phase5Result> {
    const artifacts =
      this.analyst === undefined
        ? deterministicImplementation(input)
        : await this.analyst(input);

    const plan: ImplementationPlan = {
      productId: input.productId,
      // The repo scaffolding and ops scripts are not read by any gate as *artefacts* of the build;
      // they stay generated so the analyst is only asked for what will actually be measured.
      repo: repoPlan(),
      dependencies: artifacts.dependencies,
      backend: artifacts.backend,
      frontend: artifacts.frontend,
      migrations: artifacts.migrations,
      opsScripts: opsScripts(),
      iac: artifacts.iac,
      sandbox: artifacts.sandbox,
      docs: artifacts.docs,
      localDev: artifacts.localDev,
    };

    return { plan, gate: implementationGate(plan) };
  }
}

/** Re-exported so a consumer does not have to reach into `analyst.ts` for the migration list. */
export { migrations };
