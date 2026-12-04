import { describe, expect, it } from 'vitest';
import { MasterPipeline, REQUIRED_ANALYSTS } from './index.js';
import type { PhaseAnalysts } from './index.js';
import type { Source, WebFetcher } from '@buildasaas/research';
import { deterministicArchitecture } from '@buildasaas/architecture';
import { axesFor as conceptAxesFor } from '@buildasaas/concepts';
import { deterministicGrowth } from '@buildasaas/growth';
import { deterministicImplementation } from '@buildasaas/implementation';
import { deterministicOperations } from '@buildasaas/operations';
import { axesFor } from '@buildasaas/research';
import { deterministicVerification } from '@buildasaas/verification';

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

/**
 * Every analyst supplied, and every one of them returning artifacts that satisfy its gate — the only
 * shape in which `verified` may be true. The phases 4–8 analysts delegate to their deterministic
 * baselines, which is legitimate here: the point of the test is the *wiring and the flag*, not that a
 * model was called.
 */
function fullyAnalysed(overrides: Partial<PhaseAnalysts> = {}): PhaseAnalysts {
  return {
    // The deterministic baselines, reached through the analyst seam. Using them here keeps the test
    // about the wiring and the flag rather than about a model call, which needs a provider.
    axisDeriver: (problem, maxFrequency) => axesFor(problem, maxFrequency),
    conceptAnalyst: (concept) => conceptAxesFor(concept),
    architectureAnalyst: (input) => deterministicArchitecture(input),
    implementationAnalyst: (input) => deterministicImplementation(input),
    verificationAnalyst: (input) => deterministicVerification(input),
    operationsAnalyst: (input) => deterministicOperations(input),
    growthAnalyst: (input) => deterministicGrowth(input),
    ...overrides,
  };
}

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

  it('names every analyst it was not given, so `verified: false` is explained rather than implied', async () => {
    const result = await new MasterPipeline(fetcher).run({ brief, sources });
    expect(result.gate.analystsSupplied).toEqual([]);
    expect(result.gate.analystsMissing).toEqual([...REQUIRED_ANALYSTS]);
  });

  it('sets verified when every analyst is supplied and every gate passes over their artifacts', async () => {
    const result = await new MasterPipeline(fetcher, fullyAnalysed()).run({ brief, sources });
    expect(result.gate.analystsMissing).toEqual([]);
    expect(result.gate.phasesCompleted).toBe(8);
    expect(result.gate.verified).toBe(true);
  });

  it('leaves verified false when one analyst is missing, however green the gates are', async () => {
    // `growthAnalyst` omitted: phase 8 then checks its own literals, so the run is not verified even
    // though every gate says true. This is the distinction the flag exists to make.
    const analysts = fullyAnalysed();
    delete analysts.growthAnalyst;
    const result = await new MasterPipeline(fetcher, analysts).run({ brief, sources });

    expect(result.gate.perPhase.phase8).toBe(true);
    expect(result.gate.templatesWellFormed).toBe(true);
    expect(result.gate.analystsMissing).toEqual(['growthAnalyst']);
    expect(result.gate.verified).toBe(false);
  });

  it('leaves verified false when an analyst reports a failing gate', async () => {
    // Every analyst supplied — but the verification analyst reports half its checks failing. The gate
    // fails, so the run is not verified. Flipping this to true is the failure mode this guards.
    const analysts = fullyAnalysed({
      verificationAnalyst: (input) => {
        const base = deterministicVerification(input);
        return {
          ...base,
          testRuns: base.testRuns.map((run) =>
            run.testCaseId.includes(':nfr') ? { ...run, passed: false } : run,
          ),
        };
      },
    });
    const result = await new MasterPipeline(fetcher, analysts).run({ brief, sources });

    expect(result.gate.perPhase.phase6).toBe(false);
    expect(result.gate.phasesCompleted).toBe(7);
    expect(result.gate.verified).toBe(false);
    // The failure is visible in the artifact, not just in the flag.
    expect(result.phase6.gate.coverageMet).toBe(false);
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
