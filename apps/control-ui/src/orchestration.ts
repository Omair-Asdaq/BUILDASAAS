import type { Event } from '@buildasaas/contracts';

/**
 * How an adaptive run was routed and how it ended, from its newest `orchestration.outcome` event (the
 * worker appends one when the agent path decides the run; ADR 0016). A stage retried after a declared
 * failure can decide again, so the newest event is the run's outcome. A field the payload does not
 * carry in the expected shape reads as unknown, never as a guess.
 */
export interface RunOrchestration {
  routerVersion: string | null;
  strategy: string | null;
  finalStrategy: string | null;
  reasons: string[];
  escalations: {
    from: string;
    to: string;
    trigger: string;
    attempt: number | null;
    detail: string;
  }[];
  anomalies: { kind: string; attempt: number | null; detail: string }[];
  stopReason: string | null;
  outcome: string | null;
  failureCause: string | null;
  revisionsUsed: number | null;
  /** How many outcome events the run carries; more than one means a stage decided it again. */
  decisions: number;
}

const ORCHESTRATION_OUTCOME_EVENT = 'orchestration.outcome';

type Fields = Record<string, unknown>;

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const fields = (value: unknown): Fields =>
  typeof value === 'object' && value !== null ? (value as Fields) : {};
const list = (value: unknown): Fields[] => (Array.isArray(value) ? value.map(fields) : []);

export function summarizeOrchestration(events: readonly Event[]): RunOrchestration | null {
  const outcomes = events.filter((event) => event.type === ORCHESTRATION_OUTCOME_EVENT);
  const newest = outcomes.at(-1);
  if (newest === undefined) {
    return null;
  }
  const payload = fields(newest.payload);
  const decision = fields(payload.decision);
  return {
    routerVersion: text(payload.routerVersion),
    strategy: text(decision.strategy),
    finalStrategy: text(payload.finalStrategy),
    reasons: Array.isArray(decision.reasons)
      ? decision.reasons.filter((reason): reason is string => typeof reason === 'string')
      : [],
    escalations: list(payload.escalations).map((escalation) => ({
      from: text(escalation.from) ?? 'unknown',
      to: text(escalation.to) ?? 'unknown',
      trigger: text(escalation.trigger) ?? 'unknown',
      attempt: count(escalation.attempt),
      detail: text(escalation.detail) ?? '',
    })),
    anomalies: list(payload.anomalies).map((anomaly) => ({
      kind: text(anomaly.kind) ?? 'unknown',
      attempt: count(anomaly.attempt),
      detail: text(anomaly.detail) ?? '',
    })),
    stopReason: text(payload.stopReason),
    outcome: text(payload.outcome),
    failureCause: text(payload.failureCause),
    revisionsUsed: count(payload.revisionsUsed),
    decisions: outcomes.length,
  };
}
