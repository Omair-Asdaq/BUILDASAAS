import { describe, expect, it } from 'vitest';
import { ConceptPipeline } from './index.js';
import type { Opportunity } from '@buildasaas/research';
import type { Concept } from './index.js';

function opportunity(id: string, title: string, problemIds: string[]): Opportunity {
  return { id, title, problemIds, score: 0.8, evidenceRefs: ['doc-1'] };
}

const opportunities: Opportunity[] = [
  opportunity('o1', 'invoice export automation', ['problem-1']),
  opportunity('o2', 'reporting dashboard speed', ['problem-2']),
  opportunity('o3', 'Online gambling platform', ['problem-3']),
];

const tam = (index: number): number => 2_000_000 * (index + 1);

function pipeline(config?: { minConcepts?: number }): ConceptPipeline {
  const estimateTam = (_opportunity: Opportunity, index: number): number => tam(index);
  return config === undefined
    ? new ConceptPipeline(estimateTam)
    : new ConceptPipeline(estimateTam, { config });
}

function concept(overrides: Partial<Concept> & { id: string }): Concept {
  return {
    opportunityId: 'o1',
    title: 'concept',
    valueProp: 'value',
    whyNow: 'why now',
    user: 'operations lead',
    problemIds: ['p1'],
    tamUsd: 5_000_000,
    status: 'candidate',
    ...overrides,
  };
}

describe('concept pipeline', () => {
  it('reports the surviving set in the gate, not the candidates', () => {
    const result = pipeline().run(opportunities);

    // Three candidates were generated, but the blocked market is filtered out: the ≥N floor is
    // measured on the two survivors, so it is genuinely unmet here.
    expect(result.gate.distinctConcepts).toBe(3);
    expect(result.gate.survivingConcepts).toBe(2);
    expect(result.gate.minConceptsMet).toBe(false);
    expect(result.gate.noDuplicateMerges).toBe(true);
    expect(result.gate.allAxesScored).toBe(true);
    expect(result.gate.everyConceptHasKillPath).toBe(true);
    expect(result.shortlist.length).toBeGreaterThan(0);
    expect(result.dissent).toHaveLength(result.shortlist.length);
  });

  it('meets the concept floor when enough concepts survive', () => {
    const result = pipeline({ minConcepts: 2 }).run(opportunities);
    expect(result.gate.survivingConcepts).toBe(2);
    expect(result.gate.minConceptsMet).toBe(true);
  });

  it('cannot pass the gate with zero surviving concepts', () => {
    const allBlocked = opportunities.map((entry) => ({
      ...entry,
      title: `gambling ${entry.title}`,
    }));
    const result = pipeline().run(allBlocked);

    expect(result.gate.survivingConcepts).toBe(0);
    expect(result.gate.minConceptsMet).toBe(false);
    // `every` over an empty survivor set must not read as a pass.
    expect(result.gate.allAxesScored).toBe(false);
    expect(result.gate.everyConceptHasKillPath).toBe(false);
    expect(result.shortlist).toEqual([]);
  });

  it('records every disagreement as dissent with a kill path', () => {
    const result = pipeline().run(opportunities);
    for (const dissent of result.dissent) {
      expect(dissent.killCriteria.length).toBeGreaterThan(0);
      expect(dissent.disconfirmingEvidence.length).toBeGreaterThan(0);
    }
  });

  it('filters blocked markets and low TAM with reasons', () => {
    const result = pipeline().run(opportunities);
    const gambling = result.filters.find((filter) => filter.conceptId === 'concept-o3');
    expect(gambling?.passed).toBe(false);
    expect(gambling?.reasons.join(' ')).toMatch(/legal/);

    const lowTam = pipeline().hardFilter({
      id: 'c-low',
      opportunityId: 'o',
      title: 'small idea',
      valueProp: 'x',
      whyNow: 'y',
      user: 'z',
      problemIds: ['p'],
      tamUsd: 100,
      status: 'candidate',
    });
    expect(lowTam.reasons.join(' ')).toMatch(/TAM below floor/);
  });

  it('kills bad concepts cheaply before stress-testing', () => {
    const result = pipeline().run(opportunities);
    expect(result.counters.filtered).toBe(1);
    expect(result.counters.scored).toBe(2);
    expect(result.counters.stressTested).toBeLessThanOrEqual(result.counters.scored);
  });

  it('ranks the shortlist by score, descending', () => {
    const result = pipeline().run(opportunities);
    const totals = result.shortlist.map(
      (id) => result.scores.find((score) => score.conceptId === id)?.total ?? 0,
    );
    expect(totals).toEqual([...totals].sort((a, b) => b - a));
  });

  it('dedupes concepts by title', () => {
    const dupes = [...opportunities, opportunity('o4', 'invoice export automation', ['problem-9'])];
    const concepts = pipeline().generateConcepts(dupes);
    expect(concepts).toHaveLength(3);
  });

  it('produces no duplicate merges', () => {
    const shared: Concept[] = [
      { id: 'a', opportunityId: 'o1', title: 'A', valueProp: 'a', whyNow: 'n', user: 'u', problemIds: ['p1', 'p2'], tamUsd: 2_000_000, status: 'candidate' },
      { id: 'b', opportunityId: 'o2', title: 'B', valueProp: 'b', whyNow: 'n', user: 'u', problemIds: ['p2', 'p1'], tamUsd: 2_000_000, status: 'candidate' },
    ];
    const merged = pipeline().combineConcepts(shared);
    expect(merged).toHaveLength(1);
    expect(new Set(merged.map((entry) => entry.id)).size).toBe(merged.length);
  });

  it('keeps a concept that has nothing to combine with', () => {
    const solo = concept({ id: 'solo', title: 'Solo' });
    const merged = pipeline().combineConcepts([solo]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.id).toBe('solo');
    expect(merged[0]?.title).toBe('Solo');
  });

  it('does not merge concepts that share no problem evidence', () => {
    const unproven = [
      concept({ id: 'e1', title: 'E1', problemIds: [] }),
      concept({ id: 'e2', title: 'E2', problemIds: [] }),
    ];
    const merged = pipeline().combineConcepts(unproven);
    expect(merged.map((entry) => entry.id)).toEqual(['e1', 'e2']);
  });

  it('matches a blocked market on word boundaries, not as a substring', () => {
    const adulting = pipeline().hardFilter(
      concept({ id: 'c-adulting', title: 'adulting course tracker' }),
    );
    expect(adulting.passed).toBe(true);
    expect(adulting.reasons.join(' ')).not.toMatch(/legal/);

    const adultMarket = pipeline().hardFilter(
      concept({ id: 'c-adult', title: 'adult content marketplace' }),
    );
    expect(adultMarket.reasons.join(' ')).toMatch(/legal/);
  });

  it('is reproducible for the same opportunities', () => {
    const first = pipeline().run(opportunities);
    const second = pipeline().run(opportunities);
    expect(first.shortlist).toEqual(second.shortlist);
    expect(first.scores.map((score) => score.total)).toEqual(second.scores.map((score) => score.total));
  });
});
