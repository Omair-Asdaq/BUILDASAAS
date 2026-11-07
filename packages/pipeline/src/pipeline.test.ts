import { describe, expect, it } from 'vitest';
import { MasterPipeline } from './index.js';
import type { Source, WebFetcher } from '@buildasaas/research';

const CATEGORIES = ['market', 'industry', 'competitor', 'regulation', 'community', 'review', 'trend', 'job'] as const;

const sources: Source[] = CATEGORIES.map((category, index) => ({
  id: `s${index}`,
  category,
  url: `https://example.com/${category}`,
  reliability: 0.8,
}));

const COMPLAINTS = [
  'reporting dashboard is slow and confusing',
  'reporting dashboard is slow for the finance team',
  'invoice export is missing',
  'onboarding requires manual setup',
].join('\n');

/**
 * A body whose top-ranked concept is *not* the first one generated: the long, once-repeated
 * complaint yields the second concept, and its longer value prop scores it above the first.
 */
const RANKED_COMPLAINTS = [
  'The app is slow',
  'The app is slow',
  'The app is slow',
  'Exporting the monthly close workbook by hand is difficult, slow, and requires a lot of manual cleanup by the finance team',
  'onboarding requires manual setup',
].join('\n');

/** Every candidate names a blocked market, so the hard filter leaves nothing to build. */
const ALL_BLOCKED_COMPLAINTS = [
  'gambling platform is slow and confusing',
  'gambling odds export is missing',
  'gambling onboarding requires manual setup',
].join('\n');

const fetcher: WebFetcher = {
  fetch: () => Promise.resolve({ ok: true, status: 200, contentType: 'text/plain', body: COMPLAINTS }),
};

/** Serves a fixed body, so a test can choose the shape of the Phase-1 evidence. */
function serving(body: string): WebFetcher {
  return {
    fetch: () => Promise.resolve({ ok: true, status: 200, contentType: 'text/plain', body }),
  };
}

const brief = {
  goal: 'Find underserved B2B finance pain',
  market: 'b2b-finance',
  geography: ['US'],
  timeframe: '12m',
  budgetUsd: 50,
};

describe('master pipeline (phases 1-8)', () => {
  it('runs every phase in sequence and every gate passes', async () => {
    const result = await new MasterPipeline(fetcher).run({ brief, sources });

    expect(result.gate.phasesCompleted).toBe(8);
    // The template pipeline is well formed, but it is not evidence that a product was verified.
    expect(result.gate.templatesWellFormed).toBe(true);
    expect(result.gate.verified).toBe(false);
    expect(Object.values(result.gate.perPhase)).toEqual(Array(8).fill(true));

    // Each phase produced a non-empty artifact.
    expect(result.phase1.opportunities.length).toBeGreaterThan(0);
    expect(result.phase2.concepts.length).toBeGreaterThan(0);
    expect(result.phase3.spec.requirements.length).toBeGreaterThan(0);
    expect(result.phase4.spec.components.length).toBeGreaterThan(0);
    expect(result.phase5.plan.backend.length).toBeGreaterThan(0);
    expect(result.phase6.testCases.length).toBeGreaterThan(0);
    expect(result.phase7.plan.release.steps.length).toBeGreaterThan(0);
    expect(result.phase8.plan.newRequirementIds.length).toBeGreaterThan(0);
  });

  it('carries the selected concept from Phase 2 into Phases 3-8', async () => {
    const result = await new MasterPipeline(fetcher).run({ brief, sources });
    expect(result.phase3.spec.productId).toBe(result.selectedConcept.id);
    expect(result.phase4.spec.productId).toBe(result.selectedConcept.id);
    expect(result.phase8.plan.productId).toBe(result.selectedConcept.id);
  });

  it('closes the loop: Phase 8 emits requirements that would re-enter Phase 1', async () => {
    const result = await new MasterPipeline(fetcher).run({ brief, sources });
    expect(result.phase8.gate.requirementsFeedBack).toBe(true);
    expect(result.phase8.plan.newRequirementIds.length).toBeGreaterThan(0);
  });

  it('selects the top-ranked concept, not the first one generated', async () => {
    const result = await new MasterPipeline(serving(RANKED_COMPLAINTS)).run({ brief, sources });

    // The shortlist is ranked, so its head is the selection — and here it is *not* the first
    // concept generated, which is what the previous selection returned.
    expect(result.phase2.shortlist[0]).toBe(result.selectedConcept.id);
    expect(result.selectedConcept.id).not.toBe(result.phase2.concepts[0]?.id);

    const topRanked = [...result.phase2.scores].sort((a, b) => b.total - a.total)[0];
    const selectedScore = result.phase2.scores.find(
      (score) => score.conceptId === result.selectedConcept.id,
    );
    expect(selectedScore?.total).toBe(topRanked?.total);
  });

  it('fails closed when nothing survives the Phase-2 filters', async () => {
    // Every concept names a blocked market: promoting one anyway would put a hard-filtered
    // concept in front of Phases 3-8, so the master pipeline must stop instead.
    await expect(
      new MasterPipeline(serving(ALL_BLOCKED_COMPLAINTS)).run({ brief, sources }),
    ).rejects.toThrow(/no concept survived Phase 2 filtering/);
  });
});
