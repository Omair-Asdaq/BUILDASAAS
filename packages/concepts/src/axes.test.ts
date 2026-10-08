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

    const expected = AXES.reduce(
      (sum, axis) => sum + score.axes[axis] * DEFAULT_CONCEPT_RUBRIC.weights[axis],
      0,
    );
    expect(score.total).toBeCloseTo(expected, 10);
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
