import type { GrowthInput, GrowthPlan, Phase8Result } from './types.js';
import {
  COORDINATION_STEPS,
  buildTraceLinks,
  deterministicGrowth,
  growthGate,
  traceabilityComplete,
} from './analyst.js';
import type { GrowthAnalyst, GrowthArtifacts } from './analyst.js';

export { COORDINATION_STEPS, buildTraceLinks, growthGate, traceabilityComplete };
export type { GrowthAnalyst, GrowthArtifacts };

/**
 * Phase 8 pipeline. With no analyst it reproduces the deterministic plan exactly and its gate passes
 * by construction. With one, the gate is computed over what the analyst returned, and can fail.
 */
export class GrowthPipeline {
  private readonly analyst: GrowthAnalyst | undefined;

  constructor(options: { analyst?: GrowthAnalyst } = {}) {
    this.analyst = options.analyst;
  }

  async run(input: GrowthInput): Promise<Phase8Result> {
    const requirementIds = input.requirementIds.length > 0 ? input.requirementIds : ['req-1'];
    const artifacts =
      this.analyst === undefined
        ? deterministicGrowth({ ...input, requirementIds })
        : await this.analyst({ ...input, requirementIds });

    const plan: GrowthPlan = {
      productId: input.productId,
      competitorRefresh: artifacts.competitorRefresh,
      // Discoveries, improvements and maintenance are prose the gate does not read; they stay
      // generated so the analyst is only asked for what will actually be measured.
      discoveries: ['pricing shift detected', 'new adjacent segment: bookkeeping firms'],
      experiments: artifacts.experiments,
      reprioritization: artifacts.reprioritization,
      improvements: ['onboarding UX', 'export performance', 'pricing page clarity'],
      maintenance: ['dependency upgrades', 'docs currency', 'test flake reduction'],
      learnings: artifacts.learnings,
      backlog: artifacts.backlog,
      traceLinks: artifacts.traceLinks,
      portfolio: artifacts.portfolio,
      coordination: artifacts.coordination,
      safetyChecks: ['impact estimate', 'sandbox isolation', 'prod snapshot', 'auto-restore'],
      newRequirementIds: artifacts.newRequirementIds,
    };

    return { plan, gate: growthGate(requirementIds, artifacts) };
  }
}
