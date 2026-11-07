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
     * phases 3–8 generate deterministic templates and their checks are computed over those templates,
     * so they pass for any concept that survives phase 2. A consumer must not read this as "verified".
     */
    templatesWellFormed: boolean;
    /**
     * Whether a real generation/verification run established the artifacts. Always false for this
     * template pipeline; only evidence-bearing producers may set it.
     */
    verified: boolean;
    perPhase: Record<string, boolean>;
  };
}
