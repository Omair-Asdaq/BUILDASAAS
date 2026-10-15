/** The 13 scoring axes (ROADMAP 2.5 / DATA-MODEL `score.axes`). */
export const AXES = [
  'market_size',
  'competition',
  'differentiation',
  'feasibility',
  'complexity',
  'dev_cost',
  'infra',
  'monetization',
  'cac_difficulty',
  'retention',
  'ops_risk',
  'legal',
  'scalability',
] as const;

export type AxisName = (typeof AXES)[number];

export type ConceptStatus = 'candidate' | 'filtered' | 'scored' | 'shortlisted' | 'rejected';

export interface Concept {
  id: string;
  opportunityId: string;
  title: string;
  valueProp: string;
  whyNow: string;
  user: string;
  problemIds: string[];
  tamUsd: number;
  status: ConceptStatus;
}

export interface ConceptVariant {
  id: string;
  parentId: string;
  title: string;
  valueProp: string;
}

export interface FilterResult {
  conceptId: string;
  passed: boolean;
  reasons: string[];
}

export interface ConceptScore {
  conceptId: string;
  axes: Record<AxisName, number>;
  total: number;
  weightsVersion: string;
}

export interface StressTest {
  conceptId: string;
  failureModes: string[];
  killCriteria: string[];
  disconfirmingEvidence: string[];
}

/** A recorded disagreement. Producing dissent is required before a concept is accepted. */
export interface Dissent {
  conceptId: string;
  critic: string;
  failureModes: string[];
  killCriteria: string[];
  disconfirmingEvidence: string[];
}

export interface ConceptRubric {
  version: string;
  weights: Record<AxisName, number>;
}

export interface Phase2Gate {
  distinctConcepts: number;
  /** Concepts that survived the hard filters — the set every other check below is measured on. */
  survivingConcepts: number;
  minConceptsMet: boolean;
  noDuplicateMerges: boolean;
  allAxesScored: boolean;
  everyConceptHasKillPath: boolean;
}

export interface Phase2Result {
  concepts: Concept[];
  variants: ConceptVariant[];
  merged: Concept[];
  filters: FilterResult[];
  scores: ConceptScore[];
  stressTests: StressTest[];
  shortlist: string[];
  dissent: Dissent[];
  gate: Phase2Gate;
  counters: { candidates: number; filtered: number; scored: number; stressTested: number };
}
