import type { CheckResult } from './agent-path.js';
import type { Anomaly, Escalation, Strategy } from './orchestration/types.js';

/** What a context selection included, in the short form a trace keeps. */
export interface ContextSummary {
  policy: string;
  policyVersion: string;
  stage: string;
  usedChars: number;
  budgetChars: number;
  included: number;
  omitted: number;
}

export type TraceEvent =
  | 'planned'
  | 'plan-critique'
  | 'routed'
  | 'resumed'
  | 'candidate'
  | 'review'
  | 'escalation'
  | 'anomaly'
  | 'accepted'
  | 'exhausted'
  | 'stopped'
  | 'audit'
  | 'artifact-not-recorded';

/** One step of a run, as the path records it. Append-only; never a source of control decisions. */
export interface TraceEntry {
  stage: 'plan' | 'code' | 'test' | 'review';
  event: TraceEvent;
  attempt: number | null;
  strategy: Strategy | null;
  detail: string;
  artifactHash?: string;
  candidateHash?: string;
  context?: ContextSummary;
  checks?: { name: string; status: CheckResult['status'] }[];
  verdict?: { accepted: boolean; findings: number };
  escalation?: Escalation;
  anomaly?: Anomaly;
  /** What this step's model calls cost, when the model port reported it; `null` when it did not. */
  costUsd?: number | null;
}

/** The trace of one run. Bounded, so a runaway loop cannot grow it without limit. */
export class RunTrace {
  static readonly MAX_ENTRIES = 500;
  private readonly entries: TraceEntry[] = [];
  private dropped = 0;

  add(entry: TraceEntry): void {
    if (this.entries.length >= RunTrace.MAX_ENTRIES) {
      this.dropped += 1;
      return;
    }
    this.entries.push(entry);
  }

  all(): readonly TraceEntry[] {
    return this.entries;
  }

  droppedEntries(): number {
    return this.dropped;
  }
}
