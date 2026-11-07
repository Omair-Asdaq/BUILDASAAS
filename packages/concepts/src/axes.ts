import { AXES } from './types.js';
import type { AxisName, Concept, ConceptRubric, ConceptScore } from './types.js';

/** Versioned weights (DATA-MODEL `score.weights_ref`) so rankings are reproducible. */
export const DEFAULT_CONCEPT_RUBRIC: ConceptRubric = {
  version: 'c1',
  weights: {
    market_size: 0.12,
    competition: 0.08,
    differentiation: 0.1,
    feasibility: 0.08,
    complexity: 0.06,
    dev_cost: 0.05,
    infra: 0.04,
    monetization: 0.12,
    cac_difficulty: 0.07,
    retention: 0.08,
    ops_risk: 0.05,
    legal: 0.05,
    scalability: 0.1,
  },
};

function clamp(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/**
 * An injectable analyst: a caller that has real evidence (or a model-backed Analyst) supplies the 13
 * axis values. The pipeline validates the shape through `scoreConcept`; the deterministic baseline
 * below is the offline fallback, not a claim that the values were analysed.
 */
export type ConceptAnalyst = (
  concept: Concept,
) => Record<AxisName, number> | Promise<Record<AxisName, number>>;

/** Deterministic baseline axes, used when no analyst is injected. Reproducible by construction. */
export function axesFor(concept: Concept): Record<AxisName, number> {
  const tam = clamp(concept.tamUsd / 1_000_000_000);
  return {
    market_size: tam,
    competition: 0.5,
    differentiation: clamp(concept.valueProp.length / 100),
    feasibility: 0.7,
    complexity: clamp(concept.problemIds.length / 5),
    dev_cost: 0.5,
    infra: 0.5,
    monetization: tam,
    cac_difficulty: 0.5,
    retention: 0.5,
    ops_risk: 0.4,
    legal: 0.6,
    scalability: 0.6,
  };
}

/** Every axis must be present; the total is the weighted sum. */
export function scoreConcept(
  concept: Concept,
  rubric: ConceptRubric,
  axes: Record<AxisName, number> = axesFor(concept),
): ConceptScore {
  let total = 0;
  for (const axis of AXES) {
    total += axes[axis] * rubric.weights[axis];
  }
  return { conceptId: concept.id, axes, total, weightsVersion: rubric.version };
}
