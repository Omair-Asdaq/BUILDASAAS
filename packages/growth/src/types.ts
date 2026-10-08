/** Phase 8 — Growth & Continuous Improvement (ROADMAP 8.1–8.12). Complete, deterministic generation. */

export interface GrowthInput {
  productId: string;
  requirementIds: string[];
}

export interface CompetitorDiff {
  area: string;
  change: string;
}

export interface Experiment {
  id: string;
  hypothesis: string;
  variantA: string;
  variantB: string;
  metricId: string;
  /** Share of traffic held out to protect against novelty effects (improvements §5.8). */
  holdoutPercent: number;
}

export interface BacklogItem {
  id: string;
  source: 'experiment' | 'incident' | 'research' | 'support';
  description: string;
  priority: number;
  /** Every backlog item must trace to evidence (ROADMAP 8.8). */
  evidenceRef: string;
}

/** Traceability backbone link (`docs/ARCHITECTURE.md` §6). */
export interface TraceLink {
  fromType: string;
  fromId: string;
  toType: string;
  toId: string;
  relation: string;
}

export interface PortfolioDecision {
  productId: string;
  action: 'expand' | 'maintain' | 'reprice' | 'discontinue';
  rationale: string;
}

export interface LearningRecord {
  id: string;
  source: string;
  summary: string;
}

export interface GrowthPlan {
  productId: string;
  competitorRefresh: CompetitorDiff[];
  discoveries: string[];
  experiments: Experiment[];
  reprioritization: BacklogItem[];
  improvements: string[];
  maintenance: string[];
  learnings: LearningRecord[];
  backlog: BacklogItem[];
  traceLinks: TraceLink[];
  portfolio: PortfolioDecision;
  coordination: string[];
  safetyChecks: string[];
  /** New evidence-backed requirements that re-enter Phase 1. */
  newRequirementIds: string[];
}

export interface Phase8Gate {
  requirementsFeedBack: boolean;
  traceabilityComplete: boolean;
  coordinationReviewed: boolean;
  experimentsDefined: boolean;
  evidenceBackedBacklog: boolean;
}

export interface Phase8Result {
  plan: GrowthPlan;
  gate: Phase8Gate;
}
