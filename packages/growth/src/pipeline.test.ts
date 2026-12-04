import { describe, expect, it } from 'vitest';
import {
  BACKBONE,
  COORDINATION_STEPS,
  GrowthPipeline,
  buildTraceLinks,
  deterministicGrowth,
} from './index.js';

const input = { productId: 'concept-opp-1', requirementIds: ['req-1', 'nfr-1'] };

describe('growth pipeline', () => {
  it('generates a complete growth plan whose gate passes and loops back to Phase 1', async () => {
    const { plan, gate } = await new GrowthPipeline().run(input);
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

  it('covers every ROADMAP 8.x area', async () => {
    const { plan } = await new GrowthPipeline().run(input);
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

  it('defines A/B variants that differ and hold out traffic', async () => {
    const { plan } = await new GrowthPipeline().run(input);
    for (const experiment of plan.experiments) {
      expect(experiment.variantA).not.toBe(experiment.variantB);
      expect(experiment.holdoutPercent).toBeGreaterThan(0);
    }
  });

  it('backs every backlog item with evidence', async () => {
    const { plan } = await new GrowthPipeline().run(input);
    expect(plan.backlog.every((item) => item.evidenceRef.length > 0)).toBe(true);
  });

  it('is reproducible', async () => {
    const first = await new GrowthPipeline().run(input);
    const second = await new GrowthPipeline().run(input);
    expect(first.plan).toEqual(second.plan);
  });

  it('fails the backlog gate when an analyst proposes an item with no evidence', async () => {
    // The gate must judge the backlog it was handed. Before the seam the pipeline wrote three
    // evidence-backed items and then checked those same items, so this could never fail.
    const base = deterministicGrowth(input);
    const { gate, plan } = await new GrowthPipeline({
      analyst: () => ({
        ...base,
        backlog: [
          { id: 'back:guess', source: 'support' as const, description: 'someone wanted it', priority: 3, evidenceRef: '' },
        ],
      }),
    }).run(input);
    expect(gate.evidenceBackedBacklog).toBe(false);
    expect(plan.backlog).toHaveLength(1);
  });

  it('fails the traceability gate when an analyst leaves a hop out', async () => {
    const base = deterministicGrowth(input);
    const { gate } = await new GrowthPipeline({
      analyst: () => ({
        ...base,
        traceLinks: base.traceLinks.filter((link) => link.toType !== 'outcome'),
      }),
    }).run(input);
    expect(gate.traceabilityComplete).toBe(false);
  });

  it('fails the experiments gate when an analyst defines identical variants', async () => {
    const base = deterministicGrowth(input);
    const { gate } = await new GrowthPipeline({
      analyst: () => ({
        ...base,
        experiments: base.experiments.map((experiment) => ({
          ...experiment,
          variantB: experiment.variantA,
        })),
      }),
    }).run(input);
    expect(gate.experimentsDefined).toBe(false);
  });

  it('fails the feedback gate when an analyst produces no new requirements', async () => {
    const base = deterministicGrowth(input);
    const { gate } = await new GrowthPipeline({
      analyst: () => Promise.resolve({ ...base, newRequirementIds: [] }),
    }).run(input);
    expect(gate.requirementsFeedBack).toBe(false);
  });
});
