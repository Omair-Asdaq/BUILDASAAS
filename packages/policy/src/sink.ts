import type { PolicyDecisionRecord } from '@buildasaas/shared-types';

export interface DecisionSink {
  record(decision: PolicyDecisionRecord): void;
}

/**
 * How many recent decisions the test sink keeps for inspection. Telemetry counts are maintained
 * separately, so a busy engine cannot grow this array without bound (it is a test/inspection aid,
 * not durable storage).
 */
const MAX_RETAINED_DECISIONS = 1_000;

/**
 * Test-only sink: records recent decisions and answers the telemetry questions (counts by
 * action/result). Counts are tallied as decisions arrive rather than by rescanning, and the retained
 * list is capped — an unbounded array here was a leak in any long-lived process that wired this sink
 * in by mistake.
 */
export class InMemoryDecisionSink implements DecisionSink {
  readonly decisions: PolicyDecisionRecord[] = [];
  private readonly byAction: Record<string, number> = {};
  private readonly byResult: Record<string, number> = {};

  record(decision: PolicyDecisionRecord): void {
    this.byAction[decision.action] = (this.byAction[decision.action] ?? 0) + 1;
    this.byResult[decision.result] = (this.byResult[decision.result] ?? 0) + 1;
    this.decisions.push(decision);
    if (this.decisions.length > MAX_RETAINED_DECISIONS) {
      this.decisions.shift();
    }
  }

  countByAction(): Record<string, number> {
    return { ...this.byAction };
  }

  countByResult(): Record<string, number> {
    return { ...this.byResult };
  }
}