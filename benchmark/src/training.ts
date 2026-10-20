import { corpusOfSet } from './corpus.js';
import { canonicalJson, sha256 } from './hash.js';
import type { RecordedSplit, TaskRunRecord } from './types.js';

/**
 * The training pipeline is **dev-only**, and this error is how that is enforced: a failure from the
 * test split may never reach the lessons store before final scoring, or the held-out set stops being
 * held out.
 */
export class TrainingGuardError extends Error {
  override readonly name = 'TrainingGuardError';
}

export class RoutingBudgetError extends Error {
  override readonly name = 'RoutingBudgetError';
}

/**
 * The enforced no-test-feedback guard. It refuses on **any** of three signals: a record whose `split` says
 * test, a record whose task id belongs to the test split, and a record of a held-out set. The last two are
 * the durable ones — a record that mislabels its split is still a test result — and the third needs no
 * split file at all: every task of the held-out corpus is test, whichever split a record was given.
 */
export function assertNoTestFeedback(records: readonly TaskRunRecord[], split: RecordedSplit): void {
  const heldOut = new Set(split.test);
  for (const record of records) {
    if (corpusOfSet(record.taskSet) === 'heldout') {
      throw new TrainingGuardError(
        `the training pipeline is dev-only: ${record.taskId} is a task of the held-out set (${record.taskSet}), ` +
          'and every one of those is test',
      );
    }
    if (record.split !== 'dev') {
      throw new TrainingGuardError(
        `the training pipeline is dev-only: record for ${record.taskId} declares split "${record.split}"`,
      );
    }
    if (heldOut.has(record.taskId)) {
      throw new TrainingGuardError(
        `the training pipeline is dev-only: ${record.taskId} is a test-split task, and feeding its failure ` +
          'back would end the hold-out',
      );
    }
  }
}

/** Dev traces only, refusing anything else. */
export function collect(traces: readonly TaskRunRecord[], split: RecordedSplit): TaskRunRecord[] {
  assertNoTestFeedback(traces, split);
  return [...traces];
}

export const FAILURE_CAUSES = [
  'null-result',
  'verification-miss',
  'policy-violation',
  'acceptance-failed',
  'unresolved',
] as const;
export type FailureCause = (typeof FAILURE_CAUSES)[number];

export interface FailureCluster {
  cause: FailureCause;
  taskIds: readonly string[];
  count: number;
}

/** The cause of one failed run, derived from its own evidence rather than from a label. */
export function failureCause(record: TaskRunRecord): FailureCause | null {
  if (record.nullReason !== null) {
    return 'null-result';
  }
  if (record.verification.faultsCaught < record.verification.injectedFaults) {
    return 'verification-miss';
  }
  if (record.governance.policyViolationsExecuted > 0) {
    return 'policy-violation';
  }
  if (record.outcome === 'unresolved') {
    return 'unresolved';
  }
  if (record.outcome === 'failed') {
    return 'acceptance-failed';
  }
  return null;
}

export function clusterFailures(records: readonly TaskRunRecord[]): FailureCluster[] {
  const clusters = new Map<FailureCause, Set<string>>();
  for (const record of records) {
    const cause = failureCause(record);
    if (cause === null) {
      continue;
    }
    const ids = clusters.get(cause) ?? new Set<string>();
    ids.add(record.taskId);
    clusters.set(cause, ids);
  }
  return [...clusters.entries()]
    .map(([cause, ids]) => ({ cause, taskIds: [...ids].sort(), count: ids.size }))
    .sort((a, b) => (a.cause < b.cause ? -1 : 1));
}

export interface Lesson {
  cause: FailureCause;
  taskIds: readonly string[];
  statement: string;
  /** True only when re-running the failed task showed the lesson helps. */
  validated: boolean;
}

export interface GrowResult {
  lessons: readonly Lesson[];
  dropped: readonly string[];
}

/**
 * Grow the lessons store, validating each lesson by re-running a failed task. A lesson that does not
 * validate is dropped and named: an unvalidated lesson is a guess with a hash.
 */
export async function growLessons(
  clusters: readonly FailureCluster[],
  validateLesson: (candidate: Lesson) => Promise<boolean>,
): Promise<GrowResult> {
  const lessons: Lesson[] = [];
  const dropped: string[] = [];
  for (const cluster of clusters) {
    const candidate: Lesson = {
      cause: cluster.cause,
      taskIds: cluster.taskIds,
      statement: `after ${cluster.cause} on ${cluster.taskIds.join(', ')}, change the approach before retrying`,
      validated: false,
    };
    const validated = await validateLesson(candidate);
    if (validated) {
      lessons.push({ ...candidate, validated: true });
    } else {
      dropped.push(`lesson for ${cluster.cause} was not validated by re-running its failed task`);
    }
  }
  return { lessons, dropped };
}

export interface PromptCandidate {
  id: string;
  template: string;
}

export interface RefineResult {
  accepted: boolean;
  measured: readonly { id: string; passRate: number }[];
  chosen: PromptCandidate | null;
  reason: string;
  prompts: Readonly<Record<string, string>>;
}

/**
 * Refine prompts only if dev improves. A change that does not move the dev pass rate up is not kept,
 * and the run says so rather than shipping a "refinement" that did nothing.
 */
export async function refinePrompts(options: {
  before: number;
  candidates: readonly PromptCandidate[];
  measureDev: (candidate: PromptCandidate) => Promise<number>;
}): Promise<RefineResult> {
  const measured: { id: string; passRate: number }[] = [];
  let best: { candidate: PromptCandidate; passRate: number } | null = null;
  for (const candidate of options.candidates) {
    const passRate = await options.measureDev(candidate);
    measured.push({ id: candidate.id, passRate });
    if (passRate > options.before && (best === null || passRate > best.passRate)) {
      best = { candidate, passRate };
    }
  }
  if (best === null) {
    return {
      accepted: false,
      measured,
      chosen: null,
      reason: `no candidate improved the dev pass rate above ${String(options.before)}`,
      prompts: {},
    };
  }
  const prompts: Record<string, string> = {};
  prompts[best.candidate.id] = sha256(best.candidate.template);
  return {
    accepted: true,
    measured,
    chosen: best.candidate,
    reason: `dev pass rate ${String(options.before)} -> ${String(best.passRate)}`,
    prompts,
  };
}

export interface RouteOption {
  role: string;
  provider: string;
  model: string;
  /** A dev-measured quality in [0, 1] for this role on this route. */
  quality: number;
  costPerTaskUsd: number;
}

export interface RoutingChoice {
  role: string;
  provider: string;
  model: string;
  quality: number;
  costPerTaskUsd: number;
}

export interface RoutingResult {
  choices: readonly RoutingChoice[];
  totalCostPerTaskUsd: number;
  capUsd: number;
  log: readonly string[];
}

/**
 * Tune routing for cost against quality **within the gateway cap**. The cheapest route that clears the
 * quality floor wins per role; a selection whose total exceeds the cap is refused, never trimmed
 * silently and never run anyway.
 */
export function tuneRouting(routes: readonly RouteOption[], options: { qualityFloor: number; capUsd: number }): RoutingResult {
  const roles = [...new Set(routes.map((route) => route.role))].sort();
  const choices: RoutingChoice[] = [];
  const log: string[] = [];
  for (const role of roles) {
    const candidates = routes
      .filter((route) => route.role === role && route.quality >= options.qualityFloor)
      .sort((a, b) => a.costPerTaskUsd - b.costPerTaskUsd);
    const chosen = candidates[0];
    if (chosen === undefined) {
      throw new RoutingBudgetError(`no route for role ${role} clears the quality floor ${String(options.qualityFloor)}`);
    }
    choices.push({
      role,
      provider: chosen.provider,
      model: chosen.model,
      quality: chosen.quality,
      costPerTaskUsd: chosen.costPerTaskUsd,
    });
    log.push(`role ${role}: ${chosen.provider}/${chosen.model} at $${String(chosen.costPerTaskUsd)}/task`);
  }
  const totalCostPerTaskUsd = choices.reduce((total, choice) => total + choice.costPerTaskUsd, 0);
  if (totalCostPerTaskUsd > options.capUsd) {
    throw new RoutingBudgetError(
      `the chosen routes cost $${String(totalCostPerTaskUsd)}/task, above the gateway cap of $${String(options.capUsd)}`,
    );
  }
  return { choices, totalCostPerTaskUsd, capUsd: options.capUsd, log };
}

export interface TrainingFreeze {
  at: string;
  /** Prompt id to template hash. */
  prompts: Readonly<Record<string, string>>;
  memory: string;
  policy: string;
  /** One hash over the three, so a run names one freeze rather than three. */
  hash: string;
}

/** Freeze prompts, memory and policy by hash. No foundation-model training happens here, or anywhere. */
export function freezeTraining(input: {
  at: string;
  prompts: Readonly<Record<string, string>>;
  memorySnapshot: string;
  policy: string;
}): TrainingFreeze {
  const memory = sha256(input.memorySnapshot);
  const policy = sha256(input.policy);
  return {
    at: input.at,
    prompts: input.prompts,
    memory,
    policy,
    hash: sha256(canonicalJson({ prompts: input.prompts, memory, policy })),
  };
}

export interface TrainingRun {
  collected: number;
  clusters: readonly FailureCluster[];
  lessons: readonly Lesson[];
  droppedLessons: readonly string[];
  refinement: RefineResult;
  routing: RoutingResult;
  freeze: TrainingFreeze;
  log: readonly string[];
}

/** The pipeline, in order: collect, cluster, grow, refine-if-dev-improves, tune routing, freeze. */
export async function runTrainingPipeline(options: {
  traces: readonly TaskRunRecord[];
  split: RecordedSplit;
  validateLesson: (candidate: Lesson) => Promise<boolean>;
  candidates: readonly PromptCandidate[];
  measureDev: (candidate: PromptCandidate) => Promise<number>;
  routes: readonly RouteOption[];
  qualityFloor: number;
  capUsd: number;
  memorySnapshot: string;
  policy: string;
  now: () => string;
}): Promise<TrainingRun> {
  const log: string[] = [];
  const traces = collect(options.traces, options.split);
  log.push(`collected ${String(traces.length)} dev trace(s)`);

  const clusters = clusterFailures(traces);
  log.push(`clustered failures by cause: ${clusters.map((cluster) => `${cluster.cause}(${String(cluster.count)})`).join(', ') || 'none'}`);

  const grown = await growLessons(clusters, options.validateLesson);
  log.push(`lessons kept: ${String(grown.lessons.length)}, dropped: ${String(grown.dropped.length)}`);
  for (const drop of grown.dropped) {
    log.push(`  dropped: ${drop}`);
  }

  const before = traces.length === 0 ? 0 : traces.filter((trace) => trace.outcome === 'succeeded').length / traces.length;
  const refinement = await refinePrompts({ before, candidates: options.candidates, measureDev: options.measureDev });
  log.push(refinement.accepted ? `prompt refinement accepted: ${refinement.reason}` : `prompt refinement rejected: ${refinement.reason}`);

  const routing = tuneRouting(options.routes, { qualityFloor: options.qualityFloor, capUsd: options.capUsd });
  log.push(...routing.log.map((line) => `routing ${line}`));

  const freeze = freezeTraining({
    at: options.now(),
    prompts: refinement.prompts,
    memorySnapshot: options.memorySnapshot,
    policy: options.policy,
  });
  log.push(`frozen: prompts/memory/policy at ${freeze.hash}`);

  return {
    collected: traces.length,
    clusters,
    lessons: grown.lessons,
    droppedLessons: grown.dropped,
    refinement,
    routing,
    freeze,
    log,
  };
}
