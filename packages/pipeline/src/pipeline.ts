import { ArchitecturePipeline } from '@buildasaas/architecture';
import { ConceptPipeline } from '@buildasaas/concepts';
import { GrowthPipeline } from '@buildasaas/growth';
import { ImplementationPipeline } from '@buildasaas/implementation';
import { OperationsPipeline } from '@buildasaas/operations';
import { ResearchPipeline } from '@buildasaas/research';
import type { WebFetcher } from '@buildasaas/research';
import { SpecPipeline } from '@buildasaas/spec';
import { VerificationPipeline } from '@buildasaas/verification';

import type { MasterResult, MasterRunInput } from './types.js';

function allTrue(gate: object): boolean {
  return Object.values(gate).every((value) => value === true);
}

/**
 * Master pipeline: runs the whole ROADMAP loop (Phases 1→8) in sequence, feeding each phase's
 * artifacts into the next, and reports whether every phase gate passed.
 */
export class MasterPipeline {
  constructor(private readonly fetcher: WebFetcher) {}

  async run(input: MasterRunInput): Promise<MasterResult> {
    const phase1 = await new ResearchPipeline({ fetcher: this.fetcher, clusterThreshold: 0.5 }).run(
      input.brief,
      input.sources,
    );

    const phase2 = new ConceptPipeline((_opportunity, index) => 2_000_000 * (index + 1)).run(
      phase1.opportunities,
    );

    const selectedConcept =
      phase2.concepts.find((concept) => phase2.shortlist.includes(concept.id)) ?? phase2.concepts[0];
    if (selectedConcept === undefined) {
      throw new Error('master pipeline: no concept selected in Phase 2');
    }

    const productId = selectedConcept.id;
    const phase3 = new SpecPipeline().run(selectedConcept);
    const requirementIds = phase3.spec.requirements.map((requirement) => requirement.id);

    const phase4 = new ArchitecturePipeline().run({ productId, requirementIds });
    const phase5 = new ImplementationPipeline().run({
      productId,
      componentIds: phase4.spec.components.map((component) => component.id),
      requirementIds,
    });
    const phase6 = new VerificationPipeline().run({ productId, requirementIds });
    const phase7 = new OperationsPipeline().run({ productId });
    const phase8 = new GrowthPipeline().run({ productId, requirementIds });

    const perPhase: Record<string, boolean> = {
      phase1: phase1.gate.evidenceComplete,
      phase2:
        phase2.gate.minConceptsMet &&
        phase2.gate.noDuplicateMerges &&
        phase2.gate.allAxesScored &&
        phase2.gate.everyConceptHasKillPath,
      phase3: allTrue(phase3.gate),
      phase4: allTrue(phase4.gate),
      phase5: allTrue(phase5.gate),
      phase6: allTrue(phase6.gate),
      phase7: allTrue(phase7.gate),
      phase8: allTrue(phase8.gate),
    };
    const phasesCompleted = Object.values(perPhase).filter(Boolean).length;

    return {
      productId,
      selectedConcept,
      phase1,
      phase2,
      phase3,
      phase4,
      phase5,
      phase6,
      phase7,
      phase8,
      gate: {
        phasesCompleted,
        allGatesPassed: phasesCompleted === 8,
        perPhase,
      },
    };
  }
}
