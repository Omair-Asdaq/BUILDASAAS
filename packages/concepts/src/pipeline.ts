import type { Opportunity } from '@buildasaas/research';

import { DEFAULT_CONCEPT_RUBRIC, axesFor, scoreConcept } from './axes.js';
import type { ConceptAnalyst } from './axes.js';
import type {
  Concept,
  ConceptRubric,
  ConceptScore,
  ConceptVariant,
  Dissent,
  FilterResult,
  Phase2Result,
  StressTest,
} from './types.js';

/** Estimates a concept's total addressable market; injected so it is testable. */
export type TamEstimator = (opportunity: Opportunity, index: number) => number;

export interface ConceptConfig {
  minConcepts?: number;
  shortlistSize?: number;
  minTamUsd?: number;
  /** Legal/regulatory markets that fail the hard filter outright. */
  blockedMarkets?: string[];
}

const DEFAULTS = { minConcepts: 3, shortlistSize: 3, minTamUsd: 1_000_000 };

/** Phase 2 pipeline: generate → expand → combine → hard-filter → score → stress-test → rank → dissent. */
export class ConceptPipeline {
  private readonly rubric: ConceptRubric;
  private readonly analyst: ConceptAnalyst | undefined;
  private readonly config: Required<Pick<ConceptConfig, 'minConcepts' | 'shortlistSize' | 'minTamUsd'>> & {
    blockedMarkets: string[];
  };

  constructor(
    private readonly estimateTam: TamEstimator,
    options: {
      rubric?: ConceptRubric;
      config?: ConceptConfig;
      /** An evidence- or model-backed analyst; absent, the deterministic baseline is used. */
      analyst?: ConceptAnalyst;
    } = {},
  ) {
    this.rubric = options.rubric ?? DEFAULT_CONCEPT_RUBRIC;
    this.analyst = options.analyst;
    this.config = {
      minConcepts: options.config?.minConcepts ?? DEFAULTS.minConcepts,
      shortlistSize: options.config?.shortlistSize ?? DEFAULTS.shortlistSize,
      minTamUsd: options.config?.minTamUsd ?? DEFAULTS.minTamUsd,
      blockedMarkets: options.config?.blockedMarkets ?? ['gambling', 'adult', 'weapons'],
    };
  }

  /** 2.1 — one concept per opportunity, deduped by title (distinctness). */
  generateConcepts(opportunities: readonly Opportunity[]): Concept[] {
    const seen = new Set<string>();
    const concepts: Concept[] = [];
    opportunities.forEach((opportunity, index) => {
      const title = opportunity.title.trim();
      if (seen.has(title)) {
        return;
      }
      seen.add(title);
      concepts.push({
        id: `concept-${opportunity.id}`,
        opportunityId: opportunity.id,
        title,
        valueProp: `Automate ${title}`,
        whyNow: `Rising demand for ${title}`,
        user: 'operations lead',
        problemIds: opportunity.problemIds,
        tamUsd: this.estimateTam(opportunity, index),
        status: 'candidate',
      });
    });
    return concepts;
  }

  /** 2.2 — variants/adjacencies of each concept. */
  expandConcepts(concepts: readonly Concept[]): ConceptVariant[] {
    return concepts.flatMap((concept) => [
      {
        id: `${concept.id}:lite`,
        parentId: concept.id,
        title: `${concept.title} (lightweight)`,
        valueProp: `A lightweight ${concept.title.toLowerCase()}`,
      },
      {
        id: `${concept.id}:enterprise`,
        parentId: concept.id,
        title: `${concept.title} (enterprise)`,
        valueProp: `An enterprise-grade ${concept.title.toLowerCase()}`,
      },
    ]);
  }

  /** 2.3 — merge concepts that share a problem set; dedupe so there are no duplicate merges. */
  combineConcepts(concepts: readonly Concept[]): Concept[] {
    const groups = new Map<string, Concept[]>();
    for (const concept of concepts) {
      // A concept with no supporting problems shares nothing with any other: grouping them all
      // under one empty key would merge unrelated concepts into a single bogus one, so each
      // problem-less concept gets a key of its own.
      const key =
        concept.problemIds.length === 0
          ? `solo:${concept.id}`
          : [...concept.problemIds].sort().join(',');
      const group = groups.get(key);
      if (group === undefined) {
        groups.set(key, [concept]);
      } else {
        group.push(concept);
      }
    }
    const merged: Concept[] = [];
    for (const [, group] of groups) {
      const [first, ...rest] = group;
      if (first === undefined) {
        continue;
      }
      if (rest.length === 0) {
        // Nothing to combine with: the concept is already distinct, so keep it as it stands
        // instead of discarding it.
        merged.push(first);
        continue;
      }
      merged.push({
        ...first,
        id: `merged-${[...group.map((c) => c.id)].sort().join('+')}`,
        title: `${first.title} + ${rest.map((c) => c.title).join(' + ')}`,
      });
    }
    return merged;
  }

  /** 2.4 — hard filters (legal, feasibility, TAM floor); failures recorded with reasons. */
  hardFilter(concept: Concept): FilterResult {
    const reasons: string[] = [];
    const haystack = `${concept.title} ${concept.valueProp}`.toLowerCase();
    // Whole-word matching only: a substring test blocks 'adulting' as a blocked 'adult' market.
    if (this.config.blockedMarkets.some((market) => mentionsWord(haystack, market))) {
      reasons.push('legal: blocked market');
    }
    if (concept.tamUsd < this.config.minTamUsd) {
      reasons.push(`market: TAM below floor (${concept.tamUsd} < ${this.config.minTamUsd})`);
    }
    if (concept.problemIds.length === 0) {
      reasons.push('feasibility: no supporting problem evidence');
    }
    return { conceptId: concept.id, passed: reasons.length === 0, reasons };
  }

  /** 2.5 — score survivors on all 13 axes. */
  async scoreConcepts(concepts: readonly Concept[]): Promise<ConceptScore[]> {
    const scores: ConceptScore[] = [];
    for (const concept of concepts) {
      const axes = (await this.analyst?.(concept)) ?? axesFor(concept);
      scores.push(scoreConcept(concept, this.rubric, axes));
    }
    return scores;
  }

  /** 2.6 — adversarial stress-test; every concept must yield at least one kill path. */
  stressTest(concept: Concept): StressTest {
    return {
      conceptId: concept.id,
      failureModes: ['incumbent bundles the feature', 'acquisition cost outruns retention'],
      killCriteria: [`CAC exceeds LTV within two quarters`],
      disconfirmingEvidence: [`fewer than 10 paying ${concept.user}s within 90 days`],
    };
  }

  /** 2.7 — ranked shortlist with explicit dissent records. */
  rankAndSelect(
    concepts: readonly Concept[],
    scores: readonly ConceptScore[],
    stressTests: readonly StressTest[],
  ): { shortlist: string[]; dissent: Dissent[] } {
    const totalById = new Map(scores.map((score) => [score.conceptId, score.total]));
    const stressById = new Map(stressTests.map((test) => [test.conceptId, test]));
    const ranked = [...concepts].sort(
      (a, b) => (totalById.get(b.id) ?? 0) - (totalById.get(a.id) ?? 0),
    );
    const shortlist = ranked.slice(0, this.config.shortlistSize).map((concept) => concept.id);

    const dissent: Dissent[] = shortlist.map((conceptId) => {
      const test = stressById.get(conceptId);
      const score = scores.find((entry) => entry.conceptId === conceptId);
      const lowestAxis = score === undefined ? 'unknown' : lowestAxisOf(score);
      return {
        conceptId,
        critic: 'critic:red-team',
        failureModes: test?.failureModes ?? ['unassessed'],
        killCriteria: test?.killCriteria ?? ['unassessed'],
        disconfirmingEvidence: [
          ...(test?.disconfirmingEvidence ?? []),
          `weakest axis: ${lowestAxis}`,
        ],
      };
    });
    return { shortlist, dissent };
  }

  /**
   * Runs the whole phase. Cheap gates (filter, score) run before the expensive stress-test so
   * bad concepts die early (cost discipline, ROADMAP 2.8).
   */
  async run(opportunities: readonly Opportunity[]): Promise<Phase2Result> {
    const concepts = this.generateConcepts(opportunities);
    const variants = this.expandConcepts(concepts);
    const merged = this.combineConcepts(concepts);

    const filters = concepts.map((concept) => this.hardFilter(concept));
    const survivors = concepts.filter(
      (_concept, index) => filters[index]?.passed === true,
    );

    const scores = await this.scoreConcepts(survivors);
    const stressTests = survivors.map((concept) => this.stressTest(concept));
    const { shortlist, dissent } = this.rankAndSelect(survivors, scores, stressTests);

    const distinctConcepts = new Set(concepts.map((concept) => concept.title)).size;
    const gate = {
      distinctConcepts,
      // Counted over the *survivors*, not the generated candidates: a floor measured against
      // candidates would be met by concepts the hard filter just rejected, and `every` over an
      // empty survivor set is vacuously true.
      survivingConcepts: survivors.length,
      minConceptsMet: survivors.length >= this.config.minConcepts,
      noDuplicateMerges: new Set(merged.map((concept) => concept.id)).size === merged.length,
      allAxesScored:
        scores.length > 0 && scores.every((score) => Object.keys(score.axes).length === 13),
      everyConceptHasKillPath:
        stressTests.length > 0 && stressTests.every((test) => test.killCriteria.length > 0),
    };

    return {
      concepts,
      variants,
      merged,
      filters,
      scores,
      stressTests,
      shortlist,
      dissent,
      gate,
      counters: {
        candidates: concepts.length,
        filtered: filters.filter((filter) => !filter.passed).length,
        scored: scores.length,
        stressTested: stressTests.length,
      },
    };
  }
}

function lowestAxisOf(score: ConceptScore): string {
  return Object.entries(score.axes).sort(([, a], [, b]) => a - b)[0]?.[0] ?? 'unknown';
}

/**
 * Whole-word match: the blocked term must stand on its own, so 'adult' no longer matches
 * 'adulting' and 'weapons' no longer matches a title like 'weaponsmithing'. Surrounding
 * punctuation (`adult-market`) still counts as a boundary.
 */
function mentionsWord(haystack: string, term: string): boolean {
  const needle = term.trim().toLowerCase();
  if (needle.length === 0) {
    return false;
  }
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:[^a-z0-9]|$)`).test(haystack);
}
