import { DEFAULT_FIT_OPTIONS, STRATEGY_LADDER, analyzeOutcomes, fitRouter } from '@buildasaas/runtime';
import type { FitOptions, FittedRouter, OutcomeAnalysis, OutcomeRecord, StrategyStats } from '@buildasaas/runtime';

import { assertNoTestFeedback } from './training.js';
import type { RecordedSplit, TaskRunRecord } from './types.js';

/**
 * The benchmark's side of outcome-driven orchestration: the runtime's analysis over the outcome records a
 * pass's results carry, and a learned router fitted from dev results only. Neither changes a route. A
 * fitted table is a file that D's `learned-router` ablation can be pointed at (`LIVE_LEARNED_ROUTER`), and
 * nothing more.
 */

export interface OutcomeSet {
  outcomes: OutcomeRecord[];
  /** Runs with no outcome record: A and B, which do not run the agent path, or a record from before it kept one. */
  without: number;
}

export function outcomesOf(records: readonly TaskRunRecord[]): OutcomeSet {
  const outcomes = records.flatMap((record) => (record.outcomeRecord === undefined ? [] : [record.outcomeRecord]));
  return { outcomes, without: records.length - outcomes.length };
}

/**
 * Fits a learned router from run records. Refused on the same three signals as the training pipeline — a
 * record of the test split, a test-split task, a held-out task — before the runtime's own refusal of any
 * outcome record that is not dev: a router fitted on the runs it is judged by would grade itself.
 */
export function fitFromRecords(
  records: readonly TaskRunRecord[],
  split: RecordedSplit,
  options: FitOptions = DEFAULT_FIT_OPTIONS,
): FittedRouter {
  assertNoTestFeedback(records, split);
  const { outcomes } = outcomesOf(records);
  if (outcomes.length === 0) {
    throw new Error('no record carries an outcome record: only C and D runs do, so there is nothing to fit');
  }
  return fitRouter(outcomes, options);
}

const percent = (value: number): string => `${(value * 100).toFixed(1)}%`;
const usd = (value: number | null): string => (value === null ? 'unknown' : `$${value.toFixed(4)}`);

function statsLine(stats: StrategyStats): string {
  return (
    `n ${String(stats.n)}, success ${String(stats.succeeded)} (${percent(stats.successRate)}), ` +
    `cost ${usd(stats.costUsd)}, per success ${usd(stats.costPerSuccessUsd)}, ` +
    `escalated ${percent(stats.escalationRate)}, mean revisions ${stats.meanRevisions.toFixed(2)}`
  );
}

function renderAnalysis(router: string, analysis: OutcomeAnalysis): string[] {
  const lines = [`${router}: ${String(analysis.n)} run(s)`, '  by routed strategy'];
  for (const strategy of STRATEGY_LADDER) {
    const stats = analysis.byStrategy[strategy];
    if (stats !== undefined) {
      lines.push(`    ${strategy.padEnd(9)} ${statsLine(stats)}`);
    }
  }
  lines.push('  by profile bucket and routed strategy');
  for (const cell of analysis.byBucket) {
    lines.push(`    ${`${cell.bucket} → ${cell.strategy}`.padEnd(34)} ${statsLine(cell)}`);
  }
  const { specialists, duplicatedWork } = analysis;
  lines.push(
    `  specialists: QA ran ${String(specialists.qaRuns)}, caught and then succeeded ${String(specialists.qaCatches)}; ` +
      `reviewed ${String(specialists.reviewedRuns)}, reviewer blocks ${String(specialists.reviewerBlocks)}, ` +
      `correct changes blocked ${String(specialists.correctChangesBlocked)}`,
    `  duplicated work: ${String(duplicatedWork.runsWithAnomaly)} run(s) with an anomaly (` +
      Object.entries(duplicatedWork.byKind)
        .map(([kind, count]) => `${kind} ${String(count)}`)
        .join(', ') +
      ')',
    `  correct but unaccepted: ${String(analysis.correctButUnaccepted)}`,
    `  stops: ${Object.entries(analysis.stops)
      .map(([reason, count]) => `${reason} ${String(count)}`)
      .join(', ')}`,
    ...analysis.notes.map((note) => `  note: ${note}`),
  );
  return lines;
}

/**
 * One analysis per router: the fixed path (C) and each router version D ran under are different policies,
 * and pooling them would credit one with the other's routes.
 */
export function renderOutcomes(set: OutcomeSet): string {
  const routers = [...new Set(set.outcomes.map((outcome) => outcome.routerVersion))].sort();
  const lines = [
    `outcomes: ${String(set.outcomes.length)} run(s) with an outcome record, ${String(set.without)} without ` +
      '(A and B run no agent path; a record from before outcome records has none)',
  ];
  if (set.outcomes.some((outcome) => outcome.correct === null)) {
    lines.push(
      'not every record was judged by the hidden suite; those count their own end state as success, and the notes say so',
    );
  }
  for (const router of routers) {
    lines.push(
      ...renderAnalysis(
        router,
        analyzeOutcomes(set.outcomes.filter((outcome) => outcome.routerVersion === router)),
      ),
    );
  }
  return lines.join('\n');
}

export function renderFit(fitted: FittedRouter, fittedOn: number): string {
  return [
    `${fitted.learned.version}: fitted on ${String(fittedOn)} dev outcome record(s); ` +
      `${String(Object.keys(fitted.learned.table).length)} bucket(s) learned, the rules decide the rest`,
    ...fitted.decisions.map(
      (decision) => `  ${decision.bucket.padEnd(24)} ${(decision.strategy ?? 'rules').padEnd(9)} ${decision.reason}`,
    ),
  ].join('\n');
}
