import type { Anomaly } from './types.js';

/**
 * Watches a revision loop for work that costs without progressing. Until 2026-10-19 the only bound on the loop
 * was `maxRevisions`: a coder that returned the same candidate twice, or flipped between two, spent every
 * remaining attempt the same way. Each anomaly here is observed from what the attempts produced, never from
 * what the model said about them.
 */
export interface AttemptObservation {
  attempt: number;
  /** `candidateHash` of the files the attempt wrote; empty when it wrote none. */
  candidateHash: string;
  /** The names of the checks that did not pass. */
  failing: readonly string[];
  /**
   * A digest of what the failing checks said. The same names failing is common while a revision makes
   * progress (one `test` check covers many tests); the same output twice means the revision changed
   * nothing the checks can see.
   */
  failureDigest: string;
  /** How many checks passed. */
  passedChecks: number;
  /** What the attempt's calls cost, or `null` when that is not known. */
  costUsd: number | null;
}

/** Attempts without a better result, after which rising spend counts as no progress. */
const STALE_ATTEMPTS = 2;
/** How many times the first attempt's cost the run may spend before stale attempts count. */
const SPEND_MULTIPLE = 3;

export class ProgressMonitor {
  private readonly seen: AttemptObservation[] = [];

  /** Records an attempt; returns the anomaly it shows, or `null`. */
  observe(observation: AttemptObservation): Anomaly | null {
    const previous = this.seen[this.seen.length - 1];
    const earlier = this.seen.slice(0, -1);
    this.seen.push(observation);
    const { attempt } = observation;

    if (observation.candidateHash !== '') {
      if (previous?.candidateHash === observation.candidateHash) {
        return {
          kind: 'repeated-candidate',
          attempt,
          detail: `attempt ${String(attempt)} wrote exactly what attempt ${String(previous.attempt)} wrote`,
        };
      }
      const back = earlier.find((entry) => entry.candidateHash === observation.candidateHash);
      if (back !== undefined) {
        return {
          kind: 'oscillation',
          attempt,
          detail: `attempt ${String(attempt)} returned to the candidate of attempt ${String(back.attempt)}`,
        };
      }
    }

    const signature = [...observation.failing].sort().join('|');
    if (
      previous !== undefined &&
      signature !== '' &&
      signature === [...previous.failing].sort().join('|') &&
      observation.failureDigest === previous.failureDigest &&
      observation.passedChecks <= previous.passedChecks
    ) {
      return {
        kind: 'stalled-checks',
        attempt,
        detail: `the same check(s) failed the same way on attempts ${String(previous.attempt)} and ${String(attempt)}: ${observation.failing.join(', ')}`,
      };
    }

    const costs = this.seen.map((entry) => entry.costUsd);
    const first = costs[0];
    if (
      this.seen.length > STALE_ATTEMPTS &&
      first !== null &&
      first !== undefined &&
      first > 0 &&
      costs.every((cost) => cost !== null)
    ) {
      const best = Math.max(
        ...this.seen.slice(0, -STALE_ATTEMPTS).map((entry) => entry.passedChecks),
      );
      const recent = this.seen.slice(-STALE_ATTEMPTS).map((entry) => entry.passedChecks);
      const spent = costs.reduce((total: number, cost) => total + (cost ?? 0), 0);
      if (recent.every((passed) => passed <= best) && spent >= SPEND_MULTIPLE * first) {
        return {
          kind: 'spend-without-progress',
          attempt,
          detail: `$${spent.toFixed(4)} spent, ${String(SPEND_MULTIPLE)}× the first attempt, with no check gained in ${String(STALE_ATTEMPTS)} attempts`,
        };
      }
    }
    return null;
  }

  observed(): readonly AttemptObservation[] {
    return this.seen;
  }
}
