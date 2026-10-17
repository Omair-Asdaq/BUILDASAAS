import type { ApprovalRecord } from './types.js';

/**
 * Learned governance, **as analysis only** (the deferred extension #16). From the decisions humans
 * already made, per gate: how often it was approved, denied or edited, how long a decision took, and
 * whether the history is one-sided enough to deserve an operator's look.
 *
 * What it never does: change a gate, grant a permission, or decide an approval. "Always approved" is a
 * prompt for a human to ask whether the gate still earns its interruption — it is not evidence that the
 * next request is safe, because the requests that were approved are exactly the ones a human looked at.
 * The output is a report; the policy stays where it is.
 */
export type GatePatternKind = 'always-approved' | 'always-denied' | 'mixed' | 'too-few';

export interface GatePattern {
  gateKey: string;
  decided: number;
  approved: number;
  denied: number;
  edited: number;
  escalated: number;
  /** The median time from raise to decision, or `null` when nothing was decided. */
  medianLatencyMs: number | null;
  pattern: GatePatternKind;
  /** What an operator might review — never an action the system takes. */
  note: string;
}

/** The fewest decisions a one-sided history needs before it is called a pattern rather than a few. */
export const DEFAULT_MIN_DECISIONS = 10;

function median(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  return sorted.length % 2 === 1 ? upper : ((sorted[middle - 1] ?? upper) + upper) / 2;
}

export function approvalPatterns(
  records: readonly ApprovalRecord[],
  options: { minDecisions?: number } = {},
): GatePattern[] {
  const minDecisions = options.minDecisions ?? DEFAULT_MIN_DECISIONS;
  const byGate = new Map<string, ApprovalRecord[]>();
  for (const record of records) {
    if (record.outcome === null) {
      continue;
    }
    byGate.set(record.gateKey, [...(byGate.get(record.gateKey) ?? []), record]);
  }
  const patterns: GatePattern[] = [];
  for (const [gateKey, decided] of byGate) {
    const count = (outcome: ApprovalRecord['outcome']): number =>
      decided.filter((record) => record.outcome === outcome).length;
    const approved = count('approved');
    const denied = count('denied');
    const edited = count('edited');
    const escalated = count('escalated');
    const total = decided.length;
    let pattern: GatePatternKind;
    let note: string;
    if (total < minDecisions) {
      pattern = 'too-few';
      note = `${String(total)} decision(s); fewer than ${String(minDecisions)} say nothing about this gate yet`;
    } else if (approved === total) {
      pattern = 'always-approved';
      note =
        `approved in all ${String(total)} decisions: worth asking whether this gate still earns its ` +
        'interruption — the record cannot say the next request is safe, only that these were';
    } else if (denied === total) {
      pattern = 'always-denied';
      note =
        `denied in all ${String(total)} decisions: worth asking why the agent keeps requesting this — ` +
        'a prompt or a plan may be steering it into the same refusal';
    } else {
      pattern = 'mixed';
      note = 'decided both ways: the gate is doing work';
    }
    patterns.push({
      gateKey,
      decided: total,
      approved,
      denied,
      edited,
      escalated,
      medianLatencyMs: median(
        decided
          .map((record) => record.latencyMs)
          .filter((latency): latency is number => latency !== null),
      ),
      pattern,
      note,
    });
  }
  return patterns.sort((a, b) => b.decided - a.decided || (a.gateKey < b.gateKey ? -1 : 1));
}
