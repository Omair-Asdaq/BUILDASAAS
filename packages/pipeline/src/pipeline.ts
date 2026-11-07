import { ArchitecturePipeline } from '@buildasaas/architecture';
import { ConceptPipeline } from '@buildasaas/concepts';
import type { ConceptAnalyst } from '@buildasaas/concepts';
import { GrowthPipeline } from '@buildasaas/growth';
import { ImplementationPipeline } from '@buildasaas/implementation';
import { OperationsPipeline } from '@buildasaas/operations';
import { ResearchPipeline } from '@buildasaas/research';
import type { AxisDeriver, WebFetcher } from '@buildasaas/research';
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
export interface MasterPipelineOptions {
  /** Optional model/evidence-backed analysts; absent, the deterministic baselines are used. */
  axisDeriver?: AxisDeriver;
  conceptAnalyst?: ConceptAnalyst;
}

export class MasterPipeline {
  constructor(
    private readonly fetcher: WebFetcher,
    private readonly options: MasterPipelineOptions = {},
  ) {}

  async run(input: MasterRunInput): Promise<MasterResult> {
    const phase1 = await new ResearchPipeline({
      fetcher: this.fetcher,
      clusterThreshold: 0.5,
      ...(this.options.axisDeriver === undefined
        ? {}
        : { axisDeriver: this.options.axisDeriver }),
    }).run(input.brief, input.sources);

    const phase2 = await new ConceptPipeline(
      (_opportunity, index) => 2_000_000 * (index + 1),
      this.options.conceptAnalyst === undefined
        ? {}
        : { analyst: this.options.conceptAnalyst },
    ).run(phase1.opportunities);

    // The shortlist is ranked by score, so its head is the concept Phase 2 actually selected.
    // Index the concepts by id: a `find` that calls `shortlist.includes` per concept is O(n*m).
    const conceptById = new Map(phase2.concepts.map((concept) => [concept.id, concept]));
    const survivingIds = new Set(
      phase2.filters.filter((filter) => filter.passed).map((filter) => filter.conceptId),
    );
    const topRankedId = phase2.shortlist[0];
    const selectedConcept =
      (topRankedId === undefined ? undefined : conceptById.get(topRankedId)) ??
      // Fall back to a concept that actually survived the hard filters — never to one the phase
      // just rejected (blocked market, TAM under the floor, no supporting evidence).
      phase2.concepts.find((concept) => survivingIds.has(concept.id));
    if (selectedConcept === undefined) {
      // Fail closed: with nothing surviving the Phase-2 filters there is no defensible product to
      // spec, so stop here rather than promote a filtered concept into Phases 3-8.
      throw new Error('master pipeline: no concept survived Phase 2 filtering');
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
        // The phases ran and their templates are internally well formed — nothing more. Phases 3–8
        // generate fixed artifacts and check those literals, so calling this "all gates passed" would
        // assert a verification the code has not performed.
        templatesWellFormed: phasesCompleted === 8,
        verified: false,
        perPhase,
      },
    };
  }
}
