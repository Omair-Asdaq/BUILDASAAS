export type SourceCategory =
  | 'market'
  | 'industry'
  | 'competitor'
  | 'regulation'
  | 'community'
  | 'review'
  | 'trend'
  | 'job';

export interface ResearchBrief {
  goal: string;
  market: string;
  geography: string[];
  timeframe: string;
  budgetUsd: number;
  questions?: string[];
}

/** Phase 1.1 output; the scope is human-approved before collection (ROADMAP gate). */
export interface ResearchPlan {
  goal: string;
  questions: string[];
  inclusion: string[];
  exclusion: string[];
  geography: string[];
  timeframe: string;
  budgetUsd: number;
  approved: boolean;
}

export interface Source {
  id: string;
  category: SourceCategory;
  url: string;
  /** 0..1 */
  reliability: number;
}

export interface SourceCoverage {
  category: SourceCategory;
  count: number;
}

export interface WebFetchResult {
  ok: boolean;
  status: number;
  contentType: string;
  body: string;
}

export interface RawDoc {
  id: string;
  sourceId: string;
  url: string;
  contentHash: string;
  content: string;
  fetchedAt: number;
}

export type RecordType = 'competitor' | 'price' | 'feature' | 'complaint' | 'regulation';

export interface ResearchRecord {
  id: string;
  rawDocId: string;
  type: RecordType;
  text: string;
  confidence: number;
  /** The verbatim passage of the document this record rests on, when the extractor cites one. */
  quote?: string;
}

export interface Problem {
  id: string;
  summary: string;
  frequency: number;
  /** 0..1 */
  severity: number;
  embedding: number[];
  evidenceRefs: string[];
}

export interface SignalAxes {
  demand: number;
  trendVelocity: number;
  willingnessToPay: number;
  incumbencyWeakness: number;
}

export interface Signal {
  problemId: string;
  axes: SignalAxes;
  score: number;
  rubricVersion: string;
}

export interface Opportunity {
  id: string;
  title: string;
  problemIds: string[];
  score: number;
  evidenceRefs: string[];
}

export interface EvidenceClaim {
  claim: string;
  sourceRefs: string[];
}

export interface EvidenceBundle {
  opportunityId: string;
  claims: EvidenceClaim[];
}

export interface Phase1Result {
  plan: ResearchPlan;
  sources: Source[];
  coverage: SourceCoverage[];
  docs: RawDoc[];
  failures: Source[];
  /** Sources whose content was already harvested, so they contributed nothing to this run. */
  deduped: Source[];
  records: ResearchRecord[];
  problems: Problem[];
  signals: Signal[];
  opportunities: Opportunity[];
  evidence: EvidenceBundle[];
  gate: { evidenceComplete: boolean; unsourced: number };
}
