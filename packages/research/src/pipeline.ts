import { createHash, randomUUID } from 'node:crypto';

import { HashingEmbedder, centroid, clusterByCosine } from './embedder.js';
import { HeuristicExtractor } from './extractor.js';
import { DEFAULT_RUBRIC, axesFor, scoreAxes } from './rubric.js';
import type { AxisDeriver } from './rubric.js';
import type { Rubric } from './rubric.js';
import type { Embedder, Extractor, Sleep, WebFetcher } from './ports.js';
import type {
  EvidenceBundle,
  Opportunity,
  Phase1Result,
  Problem,
  RawDoc,
  ResearchBrief,
  ResearchPlan,
  ResearchRecord,
  Signal,
  Source,
  SourceCategory,
  SourceCoverage,
} from './types.js';

const ALL_CATEGORIES: SourceCategory[] = [
  'market',
  'industry',
  'competitor',
  'regulation',
  'community',
  'review',
  'trend',
  'job',
];

export interface ResearchDeps {
  fetcher: WebFetcher;
  embedder?: Embedder;
  extractor?: Extractor;
  sleep?: Sleep;
  now?: () => number;
  rubric?: Rubric;
  retries?: number;
  clusterThreshold?: number;
  /** Optional model/evidence-backed axis derivation; absent, the deterministic baseline is used. */
  axisDeriver?: AxisDeriver;
}

/** Phase 1 pipeline: plan → sources → collect → normalize → problems → signals → opportunities → evidence. */
export class ResearchPipeline {
  private readonly embedder: Embedder;
  private readonly extractor: Extractor;
  private readonly sleep: Sleep;
  private readonly now: () => number;
  private readonly rubric: Rubric;
  private readonly retries: number;
  private readonly clusterThreshold: number;
  private readonly axisDeriver: AxisDeriver | undefined;

  constructor(private readonly deps: ResearchDeps) {
    this.embedder = deps.embedder ?? new HashingEmbedder();
    this.extractor = deps.extractor ?? new HeuristicExtractor();
    this.sleep = deps.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.now = deps.now ?? (() => Date.now());
    this.rubric = deps.rubric ?? DEFAULT_RUBRIC;
    this.retries = deps.retries ?? 2;
    this.clusterThreshold = deps.clusterThreshold ?? 0.75;
    this.axisDeriver = deps.axisDeriver;
  }

  /** Phase 1.1 — bounded search scope, with a budget ceiling (human approves before collection). */
  definePlan(brief: ResearchBrief): ResearchPlan {
    return {
      goal: brief.goal,
      questions: brief.questions ?? [`What are the top pain points in ${brief.market}?`],
      inclusion: [`market:${brief.market}`, ...brief.geography.map((geo) => `geo:${geo}`)],
      exclusion: [],
      geography: brief.geography,
      timeframe: brief.timeframe,
      budgetUsd: brief.budgetUsd,
      approved: false,
    };
  }

  /** Phase 1.2 — validate coverage across all source categories. */
  enumerateSources(candidates: readonly Source[]): {
    sources: Source[];
    coverage: SourceCoverage[];
    complete: boolean;
  } {
    const sources = [...candidates];
    const coverage = ALL_CATEGORIES.map((category) => ({
      category,
      count: sources.filter((source) => source.category === category).length,
    }));
    return { sources, coverage, complete: coverage.every((entry) => entry.count > 0) };
  }

  /**
   * Phase 1.3 — fetch with retry/backoff, hash content, and dedup. A source whose content was
   * already harvested is reported in `deduped` rather than dropped without trace: it contributed
   * nothing to the run, and that is a fact the phase has to be able to report.
   */
  async collect(
    sources: readonly Source[],
  ): Promise<{ docs: RawDoc[]; failures: Source[]; deduped: Source[] }> {
    const docs: RawDoc[] = [];
    const failures: Source[] = [];
    const deduped: Source[] = [];
    const seen = new Set<string>();

    for (const source of sources) {
      const body = await this.fetchWithRetry(source);
      if (body === null) {
        failures.push(source);
        continue;
      }
      const contentHash = createHash('sha256').update(body).digest('hex');
      if (seen.has(contentHash)) {
        deduped.push(source);
        continue;
      }
      seen.add(contentHash);
      docs.push({
        id: randomUUID(),
        sourceId: source.id,
        url: source.url,
        contentHash,
        content: body,
        fetchedAt: this.now(),
      });
    }
    return { docs, failures, deduped };
  }

  /** Phase 1.4 — normalize raw docs into typed records. */
  normalize(docs: readonly RawDoc[]): ResearchRecord[] {
    return docs.flatMap((doc) => this.extractor.extract(doc));
  }

  /** Phase 1.5 — mine recurring pain by embedding and clustering complaints. */
  mineProblems(records: readonly ResearchRecord[]): Problem[] {
    const complaints = records.filter((record) => record.type === 'complaint');
    if (complaints.length === 0) {
      return [];
    }
    const vectors = complaints.map((record) => this.embedder.embed(record.text));
    const clusters = clusterByCosine(vectors, this.clusterThreshold);

    return clusters.map((members, index) => {
      const memberRecords = members
        .map((member) => complaints[member])
        .filter((record): record is ResearchRecord => record !== undefined);
      const memberVectors = members
        .map((member) => vectors[member])
        .filter((vector): vector is number[] => vector !== undefined);
      const severity =
        memberRecords.reduce((sum, record) => sum + record.confidence, 0) /
        Math.max(1, memberRecords.length);
      return {
        id: `problem-${index + 1}`,
        summary: memberRecords[0]?.text ?? 'problem',
        frequency: memberRecords.length,
        severity,
        embedding: centroid(memberVectors),
        evidenceRefs: [...new Set(memberRecords.map((record) => record.rawDocId))],
      };
    });
  }

  /** Phase 1.6 — quantify demand with a versioned rubric (reproducible). */
  async scoreSignals(problems: readonly Problem[]): Promise<Signal[]> {
    const maxFrequency = Math.max(1, ...problems.map((problem) => problem.frequency));
    const signals: Signal[] = [];
    for (const problem of problems) {
      const axes = (await this.axisDeriver?.(problem, maxFrequency)) ?? axesFor(problem, maxFrequency);
      signals.push({
        problemId: problem.id,
        axes,
        score: scoreAxes(axes, this.rubric),
        rubricVersion: this.rubric.version,
      });
    }
    return signals;
  }

  /** Phase 1.7 — rank opportunities by signal score. */
  buildOpportunities(signals: readonly Signal[], problems: readonly Problem[]): Opportunity[] {
    const byId = new Map(problems.map((problem) => [problem.id, problem]));
    return [...signals]
      .sort((a, b) => b.score - a.score)
      .map((signal) => {
        const problem = byId.get(signal.problemId);
        return {
          id: `opp-${signal.problemId}`,
          title: problem?.summary ?? signal.problemId,
          problemIds: [signal.problemId],
          score: signal.score,
          evidenceRefs: problem?.evidenceRefs ?? [],
        };
      });
  }

  /**
   * Phase 1.8 — attach sources to every claim. Each ref is resolved through the documents this run
   * actually harvested, so a claim is sourced only by evidence that exists: a ref that resolves to
   * nothing is dropped here and the claim shows up unsourced in the gate below.
   */
  packageEvidence(
    opportunities: readonly Opportunity[],
    docs: readonly RawDoc[],
  ): EvidenceBundle[] {
    const harvested = new Set(docs.map((doc) => doc.id));
    return opportunities.map((opportunity) => ({
      opportunityId: opportunity.id,
      claims: [
        {
          claim: opportunity.title,
          sourceRefs: opportunity.evidenceRefs.filter((ref) => harvested.has(ref)),
        },
      ],
    }));
  }

  /** Gate 1 check: 100% of *claims* must carry at least one resolvable source (ROADMAP 1.8). */
  gate(evidence: readonly EvidenceBundle[]): { evidenceComplete: boolean; unsourced: number } {
    const unsourced = evidence.filter((bundle) =>
      bundle.claims.some((claim) => claim.sourceRefs.length === 0),
    ).length;
    return { evidenceComplete: unsourced === 0, unsourced };
  }

  async run(brief: ResearchBrief, candidates: readonly Source[]): Promise<Phase1Result> {
    const plan = this.definePlan(brief);
    const { sources, coverage } = this.enumerateSources(candidates);
    const { docs, failures, deduped } = await this.collect(sources);
    const records = this.normalize(docs);
    const problems = this.mineProblems(records);
    const signals = await this.scoreSignals(problems);
    const opportunities = this.buildOpportunities(signals, problems);
    const evidence = this.packageEvidence(opportunities, docs);
    return {
      plan,
      sources,
      coverage,
      docs,
      failures,
      deduped,
      records,
      problems,
      signals,
      opportunities,
      evidence,
      gate: this.gate(evidence),
    };
  }

  private async fetchWithRetry(source: Source): Promise<string | null> {
    for (let attempt = 0; attempt <= this.retries; attempt += 1) {
      try {
        const result = await this.deps.fetcher.fetch(source.url);
        if (result.ok) {
          return result.body;
        }
      } catch {
        // fall through to retry
      }
      if (attempt < this.retries) {
        await this.sleep(2 ** attempt * 10);
      }
    }
    return null;
  }
}
