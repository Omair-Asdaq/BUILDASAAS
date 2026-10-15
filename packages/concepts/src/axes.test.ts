import { describe, expect, it } from 'vitest';
import { AXES, DEFAULT_CONCEPT_RUBRIC, scoreConcept } from './index.js';
import type { Concept } from './index.js';

const concept: Concept = {
  id: 'concept-o1',
  opportunityId: 'o1',
  title: 'invoice export automation',
  valueProp: 'Automate invoice export',
  whyNow: 'rising demand',
  user: 'operations lead',
  problemIds: ['problem-1'],
  tamUsd: 500_000_000,
  status: 'candidate',
};

describe('concept axes', () => {
  it('defines exactly the 13 axes', () => {
    expect(AXES).toHaveLength(13);
  });

  it('scores every axis and sums with versioned weights', () => {
    const score = scoreConcept(concept, DEFAULT_CONCEPT_RUBRIC);
    expect(Object.keys(score.axes)).toHaveLength(13);
    expect(score.weightsVersion).toBe('c1');

    // An independent literal, hand-derived from the fixture's axes and the published weights:
    // 0.5*(.12+.08+.05+.04+.12+.07+.08) + 0.23*.10 + 0.7*.08 + 0.2*.06 + 0.4*.05 + 0.6*.05 + 0.6*.10
    // = 0.28 + 0.023 + 0.056 + 0.012 + 0.02 + 0.03 + 0.06. Recomputing the weighted sum from
    // `score.axes` would only re-run the implementation, so it would pass for any formula.
    expect(score.total).toBeCloseTo(0.481, 10);
  });

  it('is reproducible', () => {
    const a = scoreConcept(concept, DEFAULT_CONCEPT_RUBRIC);
    const b = scoreConcept(concept, DEFAULT_CONCEPT_RUBRIC);
    expect(a).toEqual(b);
  });

  it('keeps every axis within 0..1', () => {
    const score = scoreConcept({ ...concept, tamUsd: 10_000_000_000 }, DEFAULT_CONCEPT_RUBRIC);
    for (const axis of AXES) {
      expect(score.axes[axis]).toBeGreaterThanOrEqual(0);
      expect(score.axes[axis]).toBeLessThanOrEqual(1);
    }
  });
});
