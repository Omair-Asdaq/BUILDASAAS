import { describe, expect, it } from 'vitest';
import { BACKBONE, COORDINATION_STEPS, GrowthPipeline, buildTraceLinks } from './index.js';

const input = { productId: 'concept-opp-1', requirementIds: ['req-1', 'nfr-1'] };

describe('growth pipeline', () => {
  it('generates a complete growth plan whose gate passes and loops back to Phase 1', () => {
    const { plan, gate } = new GrowthPipeline().run(input);
    expect(gate).toEqual({
      requirementsFeedBack: true,
      traceabilityComplete: true,
      coordinationReviewed: true,
      experimentsDefined: true,
      evidenceBackedBacklog: true,
    });
    expect(plan.newRequirementIds.length).toBeGreaterThan(0);
    expect(plan.traceLinks).toHaveLength(input.requirementIds.length * BACKBONE.length);
  });

  it('covers every ROADMAP 8.x area', () => {
    const { plan } = new GrowthPipeline().run(input);
    expect(plan.competitorRefresh.length).toBeGreaterThan(0);
    expect(plan.discoveries.length).toBeGreaterThan(0);
    expect(plan.experiments.length).toBeGreaterThan(0);
    expect(plan.improvements.length).toBeGreaterThan(0);
    expect(plan.maintenance.length).toBeGreaterThan(0);
    expect(plan.learnings.length).toBeGreaterThan(0);
    expect(plan.backlog.length).toBeGreaterThan(0);
    expect(plan.coordination).toEqual([...COORDINATION_STEPS]);
    expect(plan.safetyChecks.length).toBeGreaterThanOrEqual(4);
    expect(plan.portfolio.action).toBe('expand');
  });

  it('builds the full requirement→outcome backbone per requirement', () => {
    const links = buildTraceLinks(['req-1']);
    expect(links.map((link) => link.toType)).toEqual([
      'component',
      'test_case',
      'deployment',
      'metric',
      'outcome',
    ]);
  });

  it('defines A/B variants that differ and hold out traffic', () => {
    const { plan } = new GrowthPipeline().run(input);
    for (const experiment of plan.experiments) {
      expect(experiment.variantA).not.toBe(experiment.variantB);
      expect(experiment.holdoutPercent).toBeGreaterThan(0);
    }
  });

  it('backs every backlog item with evidence', () => {
    const { plan } = new GrowthPipeline().run(input);
    expect(plan.backlog.every((item) => item.evidenceRef.length > 0)).toBe(true);
  });

  it('is reproducible', () => {
    const first = new GrowthPipeline().run(input);
    const second = new GrowthPipeline().run(input);
    expect(first.plan).toEqual(second.plan);
  });
});
