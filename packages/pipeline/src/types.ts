import type { Phase1Result, ResearchBrief, Source } from '@buildasaas/research';
import type { Concept, Phase2Result } from '@buildasaas/concepts';
import type { Phase3Result } from '@buildasaas/spec';
import type { Phase4Result } from '@buildasaas/architecture';
import type { Phase5Result } from '@buildasaas/implementation';
import type { Phase6Result } from '@buildasaas/verification';
import type { Phase7Result } from '@buildasaas/operations';
import type { Phase8Result } from '@buildasaas/growth';

export interface MasterRunInput {
  brief: ResearchBrief;
  sources: Source[];
}

export interface MasterResult {
  productId: string;
  selectedConcept: Concept;
  phase1: Phase1Result;
  phase2: Phase2Result;
  phase3: Phase3Result;
  phase4: Phase4Result;
  phase5: Phase5Result;
  phase6: Phase6Result;
  phase7: Phase7Result;
  phase8: Phase8Result;
  gate: {
    phasesCompleted: number;
    /**
     * Every phase produced a well-formed template result. This is **not** a verification claim:
     * phases 3–8 fall back to deterministic templates when no analyst is supplied, and their checks
     * are then computed over those same templates, so they pass for any concept that survives phase 2.
     * A consumer must not read this as "verified".
     */
    templatesWellFormed: boolean;
    /**
     * True only when **every** analyst in `REQUIRED_ANALYSTS` was supplied *and* every phase gate
     * passed over the artifacts those analysts returned. A missing analyst leaves it false (the
     * templates were checked against themselves); a supplied analyst that reported a failure leaves it
     * false too, because the gate failed. `analystsMissing` says which half was missing.
     */
    verified: boolean;
    perPhase: Record<string, boolean>;
    /** The analyst slots this run supplied, from `REQUIRED_ANALYSTS`. */
    analystsSupplied: string[];
    /** The analyst slots this run did **not** supply. Empty is a precondition for `verified`. */
    analystsMissing: string[];
  };
}
