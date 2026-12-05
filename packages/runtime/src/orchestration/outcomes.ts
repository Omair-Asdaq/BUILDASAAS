import type { PathReport } from '../agent-path.js';
import { profileBucket } from './profile.js';
import type { LearnedTable } from './router.js';
import { STRATEGY_LADDER } from './types.js';
import type {
  Anomaly,
  AnomalyKind,
  Escalation,
  StopReason,
  Strategy,
  StrategyDecision,
  TaskProfile,
} from './types.js';

/**
 * Outcome-driven orchestration: what each routing decision led to, analysed — and, from the dev split only,
 * a learned router. The analysis never changes routing by itself. A learned table is a new router version,
 * compared against the rules it would replace before anything runs on it; the same pattern as the approval
 * patterns, which suggest and never apply.
 */

/** Where a record came from. Only `dev` may train a router; the others are what a router is judged on. */
export type RunSplit = 'dev' | 'test' | 'heldout' | 'production';

export interface OutcomeRecord {
  /** The router that chose, or `fixed` for the fixed path. */
  routerVersion: string;
  contextPolicy: string;
  profile: TaskProfile;
  /** The route the task was given, before any escalation. */
  decision: StrategyDecision;
  finalStrategy: Strategy;
  escalations: readonly Escalation[];
  anomalies: readonly Anomaly[];
  stopReason: StopReason | null;
  stagesRun: readonly string[];
  revisionsUsed: number;
  costUsd: number | null;
  wallClockMs: number | null;
  /** The run's own end state. */
  outcome: 'succeeded' | 'failed' | 'unresolved';
  /**
   * Whether the change was correct by a judge the run never saw (the benchmark's hidden suite); `null` where
   * there is none. When present it, not `outcome`, is success: a run can end `unresolved` with a correct
   * change, and that over-processing is what the analysis exists to find.
   */
  correct: boolean | null;
  failureCause: string | null;
  qaRan: boolean;
  qaCaught: number;
  reviewed: boolean;
  reviewerBlocks: number;
  split: RunSplit;
}

/** The router version an outcome record names for the fixed path. */
export const FIXED_ROUTER_VERSION = 'fixed';

/** What the caller knows about a run that the path's own report does not. */
export interface RunFacts {
  outcome: OutcomeRecord['outcome'];
  correct?: boolean | null;
  failureCause?: string | null;
  stagesRun: readonly string[];
  wallClockMs?: number | null;
  split: RunSplit;
  maxRevisions: number;
  /** A fixed-path run profiles nothing itself; the caller computes the task's profile (`profileTask`). */
  profile?: TaskProfile;
}

/** One run's outcome record, or `null` for a fixed-path run whose caller supplied no profile. */
export function outcomeRecord(report: PathReport, facts: RunFacts): OutcomeRecord | null {
  const routed = report.orchestration;
  const profile = routed?.profile ?? facts.profile;
  if (profile === undefined) {
    return null;
  }
  const decision: StrategyDecision = routed?.decision ?? {
    routerVersion: FIXED_ROUTER_VERSION,
    strategy: 'reviewed',
    insert: { qa: report.qaRan, planCritique: false, review: true },
    maxRevisions: facts.maxRevisions,
    reasons: ['the fixed path reviews every run'],
  };
  return {
    routerVersion: decision.routerVersion,
    contextPolicy: report.contextPolicy,
    profile,
    decision,
    finalStrategy: routed?.finalStrategy ?? 'reviewed',
    escalations: routed?.escalations ?? [],
    anomalies: routed?.anomalies ?? [],
    stopReason: routed?.stopReason ?? null,
    stagesRun: facts.stagesRun,
    revisionsUsed: report.revisionsUsed,
    costUsd: report.costUsd,
    wallClockMs: facts.wallClockMs ?? null,
    outcome: facts.outcome,
    correct: facts.correct ?? null,
    failureCause: facts.failureCause ?? null,
    qaRan: report.qaRan,
    qaCaught: report.qaCaught,
    reviewed: report.reviewed,
    reviewerBlocks: report.reviewerBlocks,
    split: facts.split,
  };
}

/** Success as the analysis counts it: the independent judge where there is one, else the run's own end. */
export function outcomeSucceeded(record: OutcomeRecord): boolean {
  return record.correct ?? record.outcome === 'succeeded';
}

export interface StrategyStats {
  n: number;
  succeeded: number;
  successRate: number;
  /** Total cost of the runs whose cost is known; `null` when none is. */
  costUsd: number | null;
  /** The known cost over the successes among the same runs; `null` without both. */
  costPerSuccessUsd: number | null;
  /** Share of runs that climbed at least one rung. */
  escalationRate: number;
  meanRevisions: number;
}

export interface BucketStats extends StrategyStats {
  bucket: string;
  /** The strategy the bucket's tasks were routed to, before any escalation. */
  strategy: Strategy;
}

export interface SpecialistValue {
  qaRuns: number;
  /** QA sent the coder back, and the run then succeeded. */
  qaCatches: number;
  reviewedRuns: number;
  reviewerBlocks: number;
  /** Runs a reviewer blocked whose final change the independent judge passed: correct work blocked. */
  correctChangesBlocked: number;
}

export interface OutcomeAnalysis {
  n: number;
  /** By the strategy each task was routed to, before any escalation. */
  byStrategy: Partial<Record<Strategy, StrategyStats>>;
  /** By profile bucket and routed strategy, buckets in name order. */
  byBucket: BucketStats[];
  specialists: SpecialistValue;
  /** Work spent without progress: the anomalies the loop observed. */
  duplicatedWork: { runsWithAnomaly: number; byKind: Record<AnomalyKind, number> };
  /** Runs that ended without a verdict although the independent judge passed their change. */
  correctButUnaccepted: number;
  stops: Record<StopReason, number>;
  notes: string[];
}

/** Fewer runs than this in a cell, and the analysis says the cell is too small to read. */
export const MIN_READABLE_RUNS = 5;

function statsOf(records: readonly OutcomeRecord[]): StrategyStats {
  const n = records.length;
  const ok = records.filter(outcomeSucceeded).length;
  const costed = records.filter((record) => record.costUsd !== null);
  const cost =
    costed.length === 0 ? null : costed.reduce((total, record) => total + (record.costUsd ?? 0), 0);
  const costedOk = costed.filter(outcomeSucceeded).length;
  return {
    n,
    succeeded: ok,
    successRate: n === 0 ? 0 : ok / n,
    costUsd: cost,
    costPerSuccessUsd: cost === null || costedOk === 0 ? null : cost / costedOk,
    escalationRate:
      n === 0 ? 0 : records.filter((record) => record.escalations.length > 0).length / n,
    meanRevisions:
      n === 0 ? 0 : records.reduce((total, record) => total + record.revisionsUsed, 0) / n,
  };
}

function groupBy<K>(
  records: readonly OutcomeRecord[],
  key: (record: OutcomeRecord) => K,
): Map<K, OutcomeRecord[]> {
  const groups = new Map<K, OutcomeRecord[]>();
  for (const record of records) {
    const k = key(record);
    const group = groups.get(k);
    if (group === undefined) {
      groups.set(k, [record]);
    } else {
      group.push(record);
    }
  }
  return groups;
}

/** What the routing decisions led to. Pure, and analysis only: nothing here changes a route. */
export function analyzeOutcomes(records: readonly OutcomeRecord[]): OutcomeAnalysis {
  const byStrategy: Partial<Record<Strategy, StrategyStats>> = {};
  for (const [strategy, group] of groupBy(records, (record) => record.decision.strategy)) {
    byStrategy[strategy] = statsOf(group);
  }

  const byBucket: BucketStats[] = [];
  for (const [bucket, group] of groupBy(records, (record) => profileBucket(record.profile))) {
    for (const strategy of STRATEGY_LADDER) {
      const routed = group.filter((record) => record.decision.strategy === strategy);
      if (routed.length > 0) {
        byBucket.push({ bucket, strategy, ...statsOf(routed) });
      }
    }
  }
  byBucket.sort((a, b) =>
    a.bucket === b.bucket
      ? STRATEGY_LADDER.indexOf(a.strategy) - STRATEGY_LADDER.indexOf(b.strategy)
      : a.bucket < b.bucket
        ? -1
        : 1,
  );

  const byKind: Record<AnomalyKind, number> = {
    'repeated-candidate': 0,
    oscillation: 0,
    'stalled-checks': 0,
    'spend-without-progress': 0,
  };
  for (const record of records) {
    for (const anomaly of record.anomalies) {
      byKind[anomaly.kind] += 1;
    }
  }
  const stops: Record<StopReason, number> = {
    budget: 0,
    'no-progress': 0,
    'no-revision': 0,
    'clarification-declined': 0,
    'plan-revision-exhausted': 0,
  };
  for (const record of records) {
    if (record.stopReason !== null) {
      stops[record.stopReason] += 1;
    }
  }

  const unaccepted = (record: OutcomeRecord): boolean =>
    record.outcome !== 'succeeded' && record.correct === true;
  const specialists: SpecialistValue = {
    qaRuns: records.filter((record) => record.qaRan).length,
    qaCatches: records.filter((record) => record.qaCaught > 0 && outcomeSucceeded(record)).length,
    reviewedRuns: records.filter((record) => record.reviewed).length,
    reviewerBlocks: records.reduce((total, record) => total + record.reviewerBlocks, 0),
    correctChangesBlocked: records.filter(
      (record) => record.reviewerBlocks > 0 && unaccepted(record),
    ).length,
  };
  const correctButUnaccepted = records.filter(unaccepted).length;

  const notes: string[] = [];
  const small = byBucket.filter((cell) => cell.n < MIN_READABLE_RUNS);
  if (small.length > 0) {
    notes.push(
      `${String(small.length)} bucket/strategy cell(s) hold fewer than ${String(MIN_READABLE_RUNS)} runs and are too small to read: ${small.map((cell) => `${cell.bucket} → ${cell.strategy} (n=${String(cell.n)})`).join(', ')}`,
    );
  }
  if (records.some((record) => record.correct === null)) {
    notes.push(
      'some records have no independent judge, so their success is the run’s own end state',
    );
  }
  if (correctButUnaccepted > 0) {
    notes.push(
      `${String(correctButUnaccepted)} run(s) ended without acceptance although the independent judge passed the change: over-processing`,
    );
  }

  return {
    n: records.length,
    byStrategy,
    byBucket,
    specialists,
    duplicatedWork: {
      runsWithAnomaly: records.filter((record) => record.anomalies.length > 0).length,
      byKind,
    },
    correctButUnaccepted,
    stops,
    notes,
  };
}

export interface FitOptions {
  version: string;
  /** Fewer runs than this under a strategy in a bucket, and that strategy is not judged there. */
  minRuns: number;
  /** A cheaper strategy is chosen when its success rate is within this of the best one's. */
  tolerance: number;
}

export const DEFAULT_FIT_OPTIONS: FitOptions = {
  version: 'router@2-learned',
  minRuns: MIN_READABLE_RUNS,
  tolerance: 0.05,
};

export interface FittedRouter {
  learned: LearnedTable;
  /** Per bucket: the strategy chosen, or `null` when none could be, and why. */
  decisions: { bucket: string; strategy: Strategy | null; reason: string }[];
}

/**
 * A learned router: per profile bucket, the cheapest strategy (ladder order) whose dev success rate is
 * within `tolerance` of the best judged there. Interpretable on purpose — a table a person can read and
 * argue with. Fitted on the dev split only, and it refuses anything else: a router fitted on the runs it is
 * judged by would grade itself. A bucket without enough runs gets no entry, so the rules decide there.
 */
export function fitRouter(
  records: readonly OutcomeRecord[],
  options: FitOptions = DEFAULT_FIT_OPTIONS,
): FittedRouter {
  const leaked = records.filter((record) => record.split !== 'dev');
  if (leaked.length > 0) {
    const splits = [...new Set(leaked.map((record) => record.split))].sort().join(', ');
    throw new Error(
      `fitRouter: ${String(leaked.length)} record(s) are not from the dev split (${splits}); a router is never fitted on the outcomes it is judged by`,
    );
  }
  const table: Record<string, Strategy> = {};
  const decisions: FittedRouter['decisions'] = [];
  const buckets = groupBy(records, (record) => profileBucket(record.profile));
  for (const bucket of [...buckets.keys()].sort()) {
    const group = buckets.get(bucket) ?? [];
    const judged = STRATEGY_LADDER.map((strategy) => ({
      strategy,
      stats: statsOf(group.filter((record) => record.decision.strategy === strategy)),
    })).filter((entry) => entry.stats.n >= options.minRuns);
    if (judged.length === 0) {
      decisions.push({
        bucket,
        strategy: null,
        reason: `no strategy has ${String(options.minRuns)} runs here; the rules decide`,
      });
      continue;
    }
    const best = judged.reduce((top, entry) =>
      entry.stats.successRate > top.stats.successRate ? entry : top,
    );
    const chosen =
      judged.find(
        (entry) => entry.stats.successRate >= best.stats.successRate - options.tolerance,
      ) ?? best;
    table[bucket] = chosen.strategy;
    const rate = (entry: (typeof judged)[number]): string =>
      `${entry.strategy} ${(entry.stats.successRate * 100).toFixed(1)}% of ${String(entry.stats.n)}`;
    decisions.push({
      bucket,
      strategy: chosen.strategy,
      reason:
        chosen === best
          ? `${rate(chosen)} is the best judged here`
          : `${rate(chosen)} is within ${(options.tolerance * 100).toFixed(1)} pp of the best, ${rate(best)}, and cheaper`,
    });
  }
  return { learned: { version: options.version, table }, decisions };
}

/**
 * The mean cost of one run per routed strategy, over the runs whose cost is known — what the router needs
 * to keep a choice inside a budget. A strategy with no costed run has no estimate: none is made up.
 */
export function expectedCostUsd(
  records: readonly OutcomeRecord[],
): Partial<Record<Strategy, number>> {
  const expected: Partial<Record<Strategy, number>> = {};
  for (const [strategy, group] of groupBy(records, (record) => record.decision.strategy)) {
    const costs = group
      .map((record) => record.costUsd)
      .filter((cost): cost is number => cost !== null);
    if (costs.length > 0) {
      expected[strategy] = costs.reduce((total, cost) => total + cost, 0) / costs.length;
    }
  }
  return expected;
}
