import type { ScoreDistribution, Verifier } from './adversarial.js';

/** Map a score index (0..G-1) to its value on the (0,1] scale. */
export function scoreValue(index: number, granularity: number): number {
  return (index + 1) / granularity;
}

/**
 * Expectation over the verifier's scoring distribution. This is the key difference from a
 * discrete judge: taking the expectation kills ties and gives calibrated separation.
 */
export function expectedScore(distribution: ScoreDistribution, granularity: number): number {
  let total = 0;
  for (let g = 0; g < granularity; g += 1) {
    total += (distribution[g] ?? 0) * scoreValue(g, granularity);
  }
  return total;
}

/** Discrete judge baseline: the single highest-probability token (collapses to ties). */
export function discreteScore(distribution: ScoreDistribution, granularity: number): number {
  let best = 0;
  for (let g = 1; g < granularity; g += 1) {
    if ((distribution[g] ?? 0) > (distribution[best] ?? 0)) {
      best = g;
    }
  }
  return scoreValue(best, granularity);
}

export interface VerifyOptions {
  /** Evaluation criteria (criteria decomposition, C). */
  criteria: string[];
  /** Repeated evaluations (K). */
  repeats: number;
  /** Score granularity (G). */
  granularity: number;
}

/**
 * Bounded text of a candidate artifact. A verifier is shown the work itself, never just its id, and
 * an unbounded artifact must not be able to blow up a prompt — so this is the single place the
 * artifact is turned into review text (a non-serializable payload degrades to empty, not to
 * `[object Object]`).
 */
export function candidateText(content: unknown, maxChars = 4_000): string {
  if (typeof content === 'string') {
    return content.length > maxChars ? content.slice(0, maxChars) : content;
  }
  try {
    const json = JSON.stringify(content) ?? '';
    return json.length > maxChars ? json.slice(0, maxChars) : json;
  } catch {
    return '';
  }
}

/** Continuous verification with score granularity × repeated evaluation × criteria decomposition. */
export async function verifyCandidate(
  verifier: Verifier,
  candidateId: string,
  content: string,
  options: VerifyOptions,
): Promise<number> {
  let total = 0;
  let count = 0;
  for (const criterion of options.criteria) {
    for (let k = 0; k < options.repeats; k += 1) {
      const distribution = await verifier.distribution(candidateId, content, criterion, options.granularity);
      total += expectedScore(distribution, options.granularity);
      count += 1;
    }
  }
  return count === 0 ? 0 : total / count;
}

/** A deterministic verifier scoring a fixed value — for wiring and tests without model calls. */
export function fixedVerifier(score: number): Verifier {
  return {
    distribution: (_candidateId, _content, _criterion, granularity) => {
      // A score at or below zero is unrepresentable in a distribution over (0,1] tokens, so it is
      // expressed as the all-zero distribution — an expectation of exactly 0, not a clamped 1/G.
      if (score <= 0) {
        return Promise.resolve(new Array<number>(granularity).fill(0));
      }
      const distribution = new Array<number>(granularity).fill(0);
      const index = Math.min(granularity - 1, Math.max(0, Math.round(score * granularity) - 1));
      distribution[index] = 1;
      return Promise.resolve(distribution);
    },
  };
}
