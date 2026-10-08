import type { PolicyDecisionRecord } from '@buildasaas/shared-types';

export interface DecisionSink {
  record(decision: PolicyDecisionRecord): void;
}

/** Records every decision and answers the telemetry questions (counts by action/result). */
export class InMemoryDecisionSink implements DecisionSink {
  readonly decisions: PolicyDecisionRecord[] = [];

  record(decision: PolicyDecisionRecord): void {
    this.decisions.push(decision);
  }

  countByAction(): Record<string, number> {
    return this.tally((decision) => decision.action);
  }

  countByResult(): Record<string, number> {
    return this.tally((decision) => decision.result);
  }

  private tally(select: (decision: PolicyDecisionRecord) => string): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const decision of this.decisions) {
      const key = select(decision);
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }
}
