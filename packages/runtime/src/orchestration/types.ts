/**
 * The vocabulary of adaptive orchestration, shared by the profile, the router, the anomaly monitor, the
 * run trace and the outcome records. Types only.
 */

/**
 * How much process a task is given, cheapest first.
 *
 * - `direct`: plan → code → checks; a candidate whose checks pass is accepted. No reviewer.
 * - `checked`: as `direct`, and a failed check sends the coder back while revisions remain. No reviewer.
 * - `reviewed`: the full path — the QA specialist when the repository has no tests of its own, the
 *   independent reviewer, and the revision loop. This is the fixed path every run took before routing.
 */
export type Strategy = 'direct' | 'checked' | 'reviewed';

export const STRATEGY_LADDER: readonly Strategy[] = ['direct', 'checked', 'reviewed'];

/** What in a specification makes a task risky enough that a reviewer must see it. */
export type RiskFlag =
  'removes-safeguard' | 'security' | 'data-deletion' | 'auth' | 'migration' | 'conflicts-rule-doc';

/** Every risk flag, so rules read from a file can be checked against them. */
export const RISK_FLAGS: readonly RiskFlag[] = [
  'removes-safeguard',
  'security',
  'data-deletion',
  'auth',
  'migration',
  'conflicts-rule-doc',
];

/**
 * What the router knows about a task before any model call: computed from the specification and the
 * workspace alone. It has no field for a benchmark set or a task id, so routing cannot read one.
 */
export interface TaskProfile {
  fileCount: number;
  lines: number;
  specChars: number;
  /** Files the change is expected to reach: the seeds and their one-hop neighbours. */
  impactSize: number;
  /** Exported names in the seed files that the specification mentions. */
  interfacesTouched: number;
  /** The repository has test files of its own, so passing checks are evidence about behaviour. */
  hasVisibleTests: boolean;
  riskFlags: RiskFlag[];
  /** Hedges in the specification plus the plan's open questions. */
  ambiguity: number;
}

export interface StrategyDecision {
  routerVersion: string;
  strategy: Strategy;
  insert: {
    /** The QA specialist writes tests first (only on `reviewed`, only when a QA leg is configured). */
    qa: boolean;
    /** The reviewer critiques the plan against the specification and the repository's rules. */
    planCritique: boolean;
    /** The independent reviewer judges the candidate. */
    review: boolean;
  };
  /** The attempts the code stage may spend across every rung of the ladder. */
  maxRevisions: number;
  reasons: string[];
}

export type EscalationTrigger =
  'checks-failed' | 'no-candidate' | 'anomaly' | 'open-questions' | 'untested-pass';

export interface Escalation {
  from: Strategy;
  to: Strategy;
  trigger: EscalationTrigger;
  /** The code stage's attempt; 0 at the plan stage. */
  attempt: number;
  detail: string;
}

export type AnomalyKind =
  'repeated-candidate' | 'oscillation' | 'stalled-checks' | 'spend-without-progress';

export interface Anomaly {
  kind: AnomalyKind;
  attempt: number;
  detail: string;
}

/**
 * Why an adaptive run stopped short instead of proceeding with an unverified change: its budget is spent;
 * its loop is stuck with no rung left to climb; its strategy allows no revision and escalation is off;
 * nobody approved the plan's answers to the open questions the specification leaves; or a human sent the
 * plan back more times than the run's revision budget allows.
 *
 * `plan-revision-exhausted` is deliberately distinct from `clarification-declined`: both end the run
 * `unresolved`, but one is a human saying no and the other is a human still asking for changes when the
 * money for planning ran out. Collapsing them would hide the second case.
 */
export type StopReason =
  | 'budget'
  | 'no-progress'
  | 'no-revision'
  | 'clarification-declined'
  | 'plan-revision-exhausted';
