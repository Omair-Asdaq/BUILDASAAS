import { clamp } from './embedder.js';
import type { Problem, SignalAxes } from './types.js';

export interface Rubric {
  version: string;
  weights: SignalAxes;
}

/** Versioned weights so rankings are reproducible (ROADMAP 1.6, DATA-MODEL `signal.rubric_version`). */
export const DEFAULT_RUBRIC: Rubric = {
  version: 'r1',
  weights: { demand: 0.35, trendVelocity: 0.2, willingnessToPay: 0.25, incumbencyWeakness: 0.2 },
};

/**
 * Placeholder axis derivation from a problem's statistics. The Analyst's model replaces this;
 * keeping it deterministic makes the rubric reproducible end-to-end.
 */
export type AxisDeriver = (
  problem: Problem,
  maxFrequency: number,
) => SignalAxes | Promise<SignalAxes>;

export function axesFor(problem: Problem, maxFrequency: number): SignalAxes {
  const relative = clamp(problem.frequency / Math.max(1, maxFrequency));
  return {
    demand: relative,
    trendVelocity: relative,
    willingnessToPay: clamp(problem.severity),
    incumbencyWeakness: clamp(problem.severity),
  };
}

export function scoreAxes(axes: SignalAxes, rubric: Rubric): number {
  const { demand, trendVelocity, willingnessToPay, incumbencyWeakness } = rubric.weights;
  return (
    axes.demand * demand +
    axes.trendVelocity * trendVelocity +
    axes.willingnessToPay * willingnessToPay +
    axes.incumbencyWeakness * incumbencyWeakness
  );
}
