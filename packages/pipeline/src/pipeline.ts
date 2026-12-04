import { ArchitecturePipeline } from '@buildasaas/architecture';
import type { ArchitectureAnalyst } from '@buildasaas/architecture';
import { ConceptPipeline } from '@buildasaas/concepts';
import type { ConceptAnalyst } from '@buildasaas/concepts';
import { GrowthPipeline } from '@buildasaas/growth';
import type { GrowthAnalyst } from '@buildasaas/growth';
import { ImplementationPipeline } from '@buildasaas/implementation';
import type { ImplementationAnalyst } from '@buildasaas/implementation';
import { OperationsPipeline } from '@buildasaas/operations';
import type { OperationsAnalyst } from '@buildasaas/operations';
import { ResearchPipeline } from '@buildasaas/research';
import type { AxisDeriver, WebFetcher } from '@buildasaas/research';
import { SpecPipeline } from '@buildasaas/spec';
import { VerificationPipeline } from '@buildasaas/verification';
import type { VerificationAnalyst } from '@buildasaas/verification';

import type { MasterResult, MasterRunInput } from './types.js';

function allTrue(gate: object): boolean {
  return Object.values(gate).every((value) => value === true);
}

/** Every analyst a fully-analysed run needs. Also the record of which ones were actually supplied. */
export interface PhaseAnalysts {
  /** Phase 1 — model/evidence-backed signal axes. */
  axisDeriver?: AxisDeriver;
  /** Phase 2 — model-backed 13-axis concept scores. */
  conceptAnalyst?: ConceptAnalyst;
  /** Phase 4 — architecture artifacts (components, endpoints, observability, screens, infra, tech). */
  architectureAnalyst?: ArchitectureAnalyst;
  /** Phase 5 — implementation artifacts (pins, endpoints, pages, IaC applies, docs). */
  implementationAnalyst?: ImplementationAnalyst;
  /** Phase 6 — verification results: the tests that *actually* passed, defects, reviews. */
  verificationAnalyst?: VerificationAnalyst;
  /** Phase 7 — operations artifacts (staging, migrations, release, health checks, monitoring). */
  operationsAnalyst?: OperationsAnalyst;
  /** Phase 8 — growth artifacts (experiments, backlog, trace links). */
  growthAnalyst?: GrowthAnalyst;
}

/**
 * The names of the analyst slots a run must have filled for `verified` to be worth considering. Phase
 * 3 (spec) is absent on purpose: `SpecPipeline` derives requirements from the concept with no literal
 * gate of its own, so there is nothing there for an analyst to make honest.
 */
export const REQUIRED_ANALYSTS = [
  'axisDeriver',
  'conceptAnalyst',
  'architectureAnalyst',
  'implementationAnalyst',
  'verificationAnalyst',
  'operationsAnalyst',
  'growthAnalyst',
] as const satisfies readonly (keyof PhaseAnalysts)[];

/** Which of the seven an options bag actually supplied. Reported, so a caller can see the gap. */
export function suppliedAnalysts(analysts: PhaseAnalysts): (keyof PhaseAnalysts)[] {
  return REQUIRED_ANALYSTS.filter((name) => analysts[name] !== undefined);
}

/** The analyst slots a run was missing — empty only when every one was supplied. */
export function missingAnalysts(analysts: PhaseAnalysts): (keyof PhaseAnalysts)[] {
  return REQUIRED_ANALYSTS.filter((name) => analysts[name] === undefined);
}

/**
 * Master pipeline: runs the whole ROADMAP loop (Phases 1→8) in sequence, feeding each phase's
 * artifacts into the next, and reports whether every phase gate passed.
 */
export type MasterPipelineOptions = PhaseAnalysts;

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

    const phase4 = await new ArchitecturePipeline(
      this.options.architectureAnalyst === undefined
        ? {}
        : { analyst: this.options.architectureAnalyst },
    ).run({ productId, requirementIds });
    const phase5 = await new ImplementationPipeline(
      this.options.implementationAnalyst === undefined
        ? {}
        : { analyst: this.options.implementationAnalyst },
    ).run({
      productId,
      componentIds: phase4.spec.components.map((component) => component.id),
      requirementIds,
    });
    const phase6 = await new VerificationPipeline(
      this.options.verificationAnalyst === undefined
        ? {}
        : { analyst: this.options.verificationAnalyst },
    ).run({ productId, requirementIds });
    const phase7 = await new OperationsPipeline(
      this.options.operationsAnalyst === undefined
        ? {}
        : { analyst: this.options.operationsAnalyst },
    ).run({ productId });
    const phase8 = await new GrowthPipeline(
      this.options.growthAnalyst === undefined
        ? {}
        : { analyst: this.options.growthAnalyst },
    ).run({ productId, requirementIds });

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
    const missing = missingAnalysts(this.options);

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
        // The phases ran and their templates are internally well formed — nothing more. With no
        // analyst, phases 3–8 generate fixed artifacts and check those literals, so calling this
        // "all gates passed" would assert a verification the code has not performed.
        templatesWellFormed: phasesCompleted === 8,
        // `verified` needs **both** halves: every analyst supplied, and every gate passing over the
        // artifacts those analysts returned. Either one alone is not evidence. Notably, an analyst
        // that is supplied but reports failures leaves this false — which is the honest answer.
        verified: missing.length === 0 && phasesCompleted === 8,
        perPhase,
        // Reported alongside, so a reader can see *why* `verified` is false rather than guess.
        analystsSupplied: suppliedAnalysts(this.options),
        analystsMissing: missing,
      },
    };
  }
}
