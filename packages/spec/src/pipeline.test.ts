import { describe, expect, it } from 'vitest';
import { SpecPipeline, detectConflicts, metricsHaveEvents } from './index.js';
import type { Requirement, SuccessMetric } from './index.js';
import type { Concept } from '@buildasaas/concepts';

const concept: Concept = {
  id: 'concept-opp-1',
  opportunityId: 'opp-1',
  title: 'invoice export automation',
  valueProp: 'Automate invoice export',
  whyNow: 'rising demand',
  user: 'operations lead',
  problemIds: ['problem-1'],
  tamUsd: 500_000_000,
  status: 'shortlisted',
};

describe('spec pipeline', () => {
  it('produces a coherent PRD whose gate passes', () => {
    const { spec, gate, conflicts } = new SpecPipeline().run(concept);

    expect(spec.personas.length).toBeGreaterThan(0);
    expect(spec.jobs).toHaveLength(spec.personas.length);
    expect(spec.journeys).toHaveLength(spec.personas.length);
    expect(spec.requirements.length).toBeGreaterThanOrEqual(6);
    expect(spec.pricing.tiers).toHaveLength(3);

    expect(gate.requirementsTestable).toBe(true);
    expect(gate.noUnresolvedConflicts).toBe(true);
    expect(gate.metricsHaveEvents).toBe(true);
    expect(gate.billingComplete).toBe(true);
    expect(conflicts).toEqual([]);
  });

  it('gives every persona a job with a success metric', () => {
    const { spec } = new SpecPipeline().run(concept);
    for (const persona of spec.personas) {
      const job = spec.jobs.find((entry) => entry.personaId === persona.id);
      expect(job?.successMetric.length).toBeGreaterThan(0);
    }
  });

  it('covers every success metric with an analytics event', () => {
    const { spec } = new SpecPipeline().run(concept);
    for (const metric of spec.metrics) {
      expect(spec.analyticsEvents.some((event) => event.metricIds.includes(metric.id))).toBe(true);
    }
  });

  it('fails the metrics gate when no event emits a metric', () => {
    const { spec } = new SpecPipeline().run(concept);
    expect(metricsHaveEvents(spec.metrics, spec.analyticsEvents)).toBe(true);

    // The events are authored from the product's flows, not derived from the metric list, so a
    // metric no event emits is genuinely uncovered — and an empty product cannot pass vacuously.
    const untracked: SuccessMetric = {
      id: 'metric-untracked',
      name: 'untracked',
      target: 1,
      source: 'product analytics',
    };
    expect(metricsHaveEvents([...spec.metrics, untracked], spec.analyticsEvents)).toBe(false);
    expect(metricsHaveEvents([], spec.analyticsEvents)).toBe(false);
  });

  it('makes every requirement testable', () => {
    const { spec } = new SpecPipeline().run(concept);
    for (const requirement of spec.requirements) {
      expect(requirement.acceptanceCriteria.length).toBeGreaterThan(0);
    }
  });

  it('detects conflicting requirements', () => {
    const conflicting: Requirement[] = [
      { id: 'r1', kind: 'functional', statement: 'exports are synchronous', priority: 'must', acceptanceCriteria: ['x'] },
      { id: 'r2', kind: 'functional', statement: 'Exports are synchronous', priority: 'could', acceptanceCriteria: ['y'] },
    ];
    const conflicts = detectConflicts(conflicting);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.requirementIds).toEqual(['r1', 'r2']);
  });

  it('is reproducible for the same concept', () => {
    const first = new SpecPipeline().run(concept);
    const second = new SpecPipeline().run(concept);
    expect(first.spec.requirements).toEqual(second.spec.requirements);
    expect(first.gate).toEqual(second.gate);
  });
});
