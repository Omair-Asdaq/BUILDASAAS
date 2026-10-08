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

const fetcher: WebFetcher = {
  fetch: () => Promise.resolve({ ok: true, status: 200, contentType: 'text/plain', body: COMPLAINTS }),
};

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
    expect(result.gate.allGatesPassed).toBe(true);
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
});
