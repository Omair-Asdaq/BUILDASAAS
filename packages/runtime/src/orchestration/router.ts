import { profileBucket } from './profile.js';
import { RISK_FLAGS, STRATEGY_LADDER } from './types.js';
import type {
  Escalation,
  EscalationTrigger,
  RiskFlag,
  Strategy,
  StrategyDecision,
  TaskProfile,
} from './types.js';

/**
 * The router: from a task's profile to the cheapest strategy the evidence allows, and up the ladder only on
 * evidence. The thresholds are data (`RouterRules`), versioned and recorded with every decision, so a change
 * to them is a new router, comparable against the old one — never a silent edit.
 *
 * Two floors no rule, table or budget lowers:
 * - a task with a risk flag the rules name goes to `reviewed`, with the plan critiqued;
 * - a repository with no tests of its own goes to `reviewed` when the rules say passing checks prove too
 *   little there.
 */
export interface RouterRules {
  version: string;
  /** Risk flags that put a task on `reviewed`, plan critique included. */
  reviewedOnRisk: readonly RiskFlag[];
  /** At least this much ambiguity (hedges plus the plan's open questions) puts a task on `reviewed`. */
  reviewedAmbiguity: number;
  /** At least this much ambiguity asks a human to settle the open questions before code is written. */
  clarifyAmbiguity: number;
  /** With no visible tests, passing checks prove too little, so the task goes to `reviewed`. */
  reviewedWithoutTests: boolean;
  /**
   * A cheap rung's passing checks, in a repository with no tests of its own, climb to `reviewed` (trigger
   * `untested-pass`) instead of being accepted.
   */
  escalateUntestedPass: boolean;
  /** At least this many files in the impact estimate puts a task on `checked`. */
  checkedImpactFiles: number;
  /** At least this many lines in the repository puts a task on `checked`. */
  checkedLines: number;
  /** At least this many interfaces touched puts a task on `checked`. */
  checkedInterfaces: number;
}

/** A learned strategy per profile bucket (`fitRouter`), applied above the floors. */
export interface LearnedTable {
  version: string;
  table: Readonly<Record<string, Strategy>>;
}

export interface RouteBudget {
  /** What remains of the run's own budget, or `null` when it has none. */
  remainingUsd: number | null;
  /** The expected cost of one run under each strategy, when it has been measured. */
  expectedCostUsd?: Partial<Record<Strategy, number>>;
}

export interface RouteOptions {
  rules: RouterRules;
  maxRevisions: number;
  /** A QA leg is configured, so `reviewed` may insert it. */
  qaAvailable: boolean;
  learned?: LearnedTable;
  budget?: RouteBudget;
}

function rank(strategy: Strategy): number {
  return STRATEGY_LADDER.indexOf(strategy);
}

function decisionFor(
  strategy: Strategy,
  profile: TaskProfile,
  options: RouteOptions,
  reasons: string[],
  critique: boolean,
): StrategyDecision {
  const reviewed = strategy === 'reviewed';
  return {
    routerVersion: options.learned?.version ?? options.rules.version,
    strategy,
    insert: {
      qa: reviewed && options.qaAvailable && !profile.hasVisibleTests,
      planCritique: reviewed && critique,
      review: reviewed,
    },
    maxRevisions: options.maxRevisions,
    reasons,
  };
}

/** The strategy for a task, with every reason that chose it. */
export function route(profile: TaskProfile, options: RouteOptions): StrategyDecision {
  const { rules } = options;
  const reasons: string[] = [];
  const risky = profile.riskFlags.filter((flag) => rules.reviewedOnRisk.includes(flag));
  let floor: Strategy = 'direct';
  let critique = false;
  if (risky.length > 0) {
    floor = 'reviewed';
    critique = true;
    reasons.push(`risk: ${risky.join(', ')} — reviewed, with the plan critiqued`);
  }
  if (profile.ambiguity >= rules.reviewedAmbiguity) {
    floor = 'reviewed';
    reasons.push(
      `ambiguity ${String(profile.ambiguity)} >= ${String(rules.reviewedAmbiguity)} — reviewed`,
    );
  }
  if (!profile.hasVisibleTests && rules.reviewedWithoutTests) {
    floor = 'reviewed';
    reasons.push(
      'the repository has no tests of its own, so passing checks prove little — reviewed',
    );
  }

  let strategy: Strategy = floor;
  if (floor !== 'reviewed') {
    const large: string[] = [];
    if (profile.impactSize >= rules.checkedImpactFiles) {
      large.push(`${String(profile.impactSize)} files in reach`);
    }
    if (profile.lines >= rules.checkedLines) {
      large.push(`${String(profile.lines)} lines`);
    }
    if (profile.interfacesTouched >= rules.checkedInterfaces) {
      large.push(`${String(profile.interfacesTouched)} interfaces touched`);
    }
    strategy = large.length > 0 ? 'checked' : 'direct';
    reasons.push(
      large.length > 0 ? `size: ${large.join(', ')} — checked` : 'small and low-risk — direct',
    );

    const learned = options.learned?.table[profileBucket(profile)];
    if (learned !== undefined && learned !== strategy) {
      reasons.push(
        `learned table ${options.learned?.version ?? ''}: bucket ${profileBucket(profile)} → ${learned}`,
      );
      strategy = learned;
    }
  }

  // The budget may move a choice down to a cheaper rung it can afford — never below the floor.
  const budget = options.budget;
  const expected = budget?.expectedCostUsd;
  if (
    budget?.remainingUsd !== null &&
    budget?.remainingUsd !== undefined &&
    expected !== undefined
  ) {
    const remaining = budget.remainingUsd;
    while (rank(strategy) > rank(floor)) {
      const cost = expected[strategy];
      if (cost === undefined || cost <= remaining) {
        break;
      }
      const cheaper = STRATEGY_LADDER[rank(strategy) - 1] ?? floor;
      reasons.push(
        `budget: ${strategy} is expected to cost $${cost.toFixed(4)}, $${remaining.toFixed(4)} remains — ${cheaper}`,
      );
      strategy = cheaper;
    }
  }
  return decisionFor(strategy, profile, options, reasons, critique);
}

function asObject(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${what}: not a JSON object`);
  }
  return value as Record<string, unknown>;
}

function versionOf(record: Record<string, unknown>, what: string): string {
  const version = record.version;
  if (typeof version !== 'string' || version.trim() === '') {
    throw new Error(`${what}: version must be a non-empty string`);
  }
  return version;
}

/** Every field of a rules file; typed so that a field added to `RouterRules` must be added here too. */
const ROUTER_RULE_FIELDS: Readonly<Record<keyof RouterRules, true>> = {
  version: true,
  reviewedOnRisk: true,
  reviewedAmbiguity: true,
  clarifyAmbiguity: true,
  reviewedWithoutTests: true,
  escalateUntestedPass: true,
  checkedImpactFiles: true,
  checkedLines: true,
  checkedInterfaces: true,
};

/**
 * Router rules read from a file: every field present and of its kind, and no other, or a refusal that names the
 * field. Rules are never partly defaulted — a missing threshold would route by a number nobody chose — and a
 * field the router does not read is refused rather than ignored: a misspelt or imagined threshold would
 * otherwise sit in a pre-registered file looking as if it routed.
 */
export function parseRouterRules(value: unknown): RouterRules {
  const what = 'router rules';
  const record = asObject(value, what);
  const unknown = Object.keys(record).filter((key) => !Object.hasOwn(ROUTER_RULE_FIELDS, key));
  if (unknown.length > 0) {
    throw new Error(
      `${what}: unknown field(s) ${unknown.join(', ')} — a rules file holds exactly ${Object.keys(ROUTER_RULE_FIELDS).join(', ')}`,
    );
  }
  const risk = record.reviewedOnRisk;
  if (
    !Array.isArray(risk) ||
    !risk.every(
      (flag) => typeof flag === 'string' && (RISK_FLAGS as readonly string[]).includes(flag),
    )
  ) {
    throw new Error(`${what}: reviewedOnRisk must list risk flags from ${RISK_FLAGS.join(', ')}`);
  }
  const count = (name: string): number => {
    const field = record[name];
    if (typeof field !== 'number' || !Number.isInteger(field) || field < 0) {
      throw new Error(`${what}: ${name} must be an integer >= 0`);
    }
    return field;
  };
  const flag = (name: string): boolean => {
    const field = record[name];
    if (typeof field !== 'boolean') {
      throw new Error(`${what}: ${name} must be true or false`);
    }
    return field;
  };
  return {
    version: versionOf(record, what),
    reviewedOnRisk: risk as RiskFlag[],
    reviewedAmbiguity: count('reviewedAmbiguity'),
    clarifyAmbiguity: count('clarifyAmbiguity'),
    reviewedWithoutTests: flag('reviewedWithoutTests'),
    escalateUntestedPass: flag('escalateUntestedPass'),
    checkedImpactFiles: count('checkedImpactFiles'),
    checkedLines: count('checkedLines'),
    checkedInterfaces: count('checkedInterfaces'),
  };
}

/** A learned table read from a file (`fitRouter`'s output): a version, and a strategy per bucket. */
export function parseLearnedTable(value: unknown): LearnedTable {
  const what = 'learned router';
  const record = asObject(value, what);
  const table = asObject(record.table, `${what} table`);
  for (const [bucket, strategy] of Object.entries(table)) {
    if (
      typeof strategy !== 'string' ||
      !(STRATEGY_LADDER as readonly string[]).includes(strategy)
    ) {
      throw new Error(
        `${what}: bucket ${bucket} names no strategy (${STRATEGY_LADDER.join(', ')})`,
      );
    }
  }
  return { version: versionOf(record, what), table: table as Record<string, Strategy> };
}

/**
 * The next rung for an escalation trigger, or `null` when there is none to climb to. A failed check or a reply
 * with no candidate moves `direct` to `checked`, where a failure sends the coder back; a stuck loop, open
 * questions or a pass with nothing to test it move either cheap rung to `reviewed`, where an independent
 * reviewer's findings replace the coder's own view.
 */
export function escalate(
  decision: StrategyDecision,
  trigger: EscalationTrigger,
  context: { attempt: number; detail: string; qaAvailable: boolean; hasVisibleTests: boolean },
): { decision: StrategyDecision; escalation: Escalation } | null {
  const from = decision.strategy;
  let to: Strategy | null = null;
  if ((trigger === 'checks-failed' || trigger === 'no-candidate') && from === 'direct') {
    to = 'checked';
  } else if (
    (trigger === 'anomaly' || trigger === 'open-questions' || trigger === 'untested-pass') &&
    from !== 'reviewed'
  ) {
    to = 'reviewed';
  }
  if (to === null) {
    return null;
  }
  const reviewed = to === 'reviewed';
  return {
    decision: {
      ...decision,
      strategy: to,
      insert: {
        qa: reviewed && context.qaAvailable && !context.hasVisibleTests,
        planCritique: decision.insert.planCritique,
        review: reviewed,
      },
      reasons: [...decision.reasons, `escalated ${from} → ${to} on ${trigger}: ${context.detail}`],
    },
    escalation: { from, to, trigger, attempt: context.attempt, detail: context.detail },
  };
}

/**
 * Whether the run's own budget allows one more attempt. `null` means it does; otherwise the reason to stop.
 * A run that cannot afford to verify a change stops short — it never proceeds unverified.
 */
export function budgetStop(
  spentUsd: number | null,
  budgetUsd: number | undefined,
  nextAttemptUsd: number | undefined,
): string | null {
  if (budgetUsd === undefined || spentUsd === null) {
    return null;
  }
  if (spentUsd >= budgetUsd) {
    return `the run's budget of $${budgetUsd.toFixed(4)} is spent ($${spentUsd.toFixed(4)})`;
  }
  if (nextAttemptUsd !== undefined && spentUsd + nextAttemptUsd > budgetUsd) {
    return `another attempt is expected to cost $${nextAttemptUsd.toFixed(4)}, and only $${(budgetUsd - spentUsd).toFixed(4)} of the run's budget remains`;
  }
  return null;
}
