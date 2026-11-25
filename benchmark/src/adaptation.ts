import { corpusOfSet } from './corpus.js';
import { canonicalJson, sha256 } from './hash.js';
import {
  TrainingGuardError,
  assertNoTestFeedback,
  clusterFailures,
  freezeTraining,
  growLessons,
  refinePrompts,
  tuneRouting,
  type FailureCluster,
  type Lesson,
  type PromptCandidate,
  type RouteOption,
  type TrainingFreeze,
} from './training.js';
import type { RecordedSplit, TaskRunRecord } from './types.js';

/**
 * The seven-step adaptation workflow, dev-only and allowlist-guarded.
 *
 * The proposal's Training Pipeline is: collect traces, cluster failures, grow validated lessons,
 * refine prompts, tune routing, freeze, and then — only after a separate authorisation — run the test
 * split once. This module implements steps 1–6 and the preflight for step 7. Two rules are enforced
 * rather than stated:
 *
 *   - **trusted task identity.** A trace is admitted only if its task id is in the *frozen dev
 *     allowlist* and is on the dev side of the recorded split. An unknown id is refused, not ignored;
 *     a test-split id is refused by identity even if someone put it in the allowlist; a held-out task
 *     is refused by its set.
 *   - **immutable versions.** Every prompt, lesson and route is addressed by a content hash. A freeze
 *     names the hashes, so a changed prompt cannot be reported under an old version.
 *
 * Nothing here calls a model. `validateLesson` and `measureDev` are ports: the offline path rejects an
 * unvalidated lesson and accepts no prompt it did not measure.
 */

export class AdaptationGuardError extends Error {
  override readonly name = 'AdaptationGuardError';
}

export interface AdaptationAllowlist {
  /** The immutable dev task ids this pass may learn from. */
  tasks: readonly string[];
  /** Where the list came from, e.g. `semester/split.json#dev`. */
  source: string;
}

/**
 * Recorded dev evidence from **approved live development runs**. This is what turns the offline
 * preflight into a pass that may validate a lesson or select a prompt/route: every claim carries the
 * run id and timestamp that produced it, so a reader can go back to the transcript.
 */
export interface DevEvidence {
  /** Where the evidence came from, e.g. `c-revised dev run 2026-11-25, transcripts in …`. */
  source: string;
  /** A re-run of the same failed task with the lesson: only before-failed / after-passed validates it. */
  lessonReruns?: readonly {
    taskId: string;
    cause?: string;
    beforeRunId: string;
    afterRunId: string;
    beforePassed: boolean;
    afterPassed: boolean;
    at: string;
  }[];
  /** Paired measurements of one prompt candidate: the same task before and after the prompt change. */
  promptMeasurements?: readonly {
    candidateId: string;
    taskId: string;
    runId: string;
    beforePassed: boolean;
    afterPassed: boolean;
    at: string;
  }[];
  /** Routes measured on dev, with the run ids that measured them. */
  routeMeasurements?: readonly {
    role: string;
    provider: string;
    model: string;
    quality: number;
    costPerTaskUsd: number;
    runIds: readonly string[];
    at: string;
  }[];
}

export interface AdaptationRequest {
  traces: readonly TaskRunRecord[];
  split: RecordedSplit;
  /**
   * The digest of the **canonical corpus split** (`split.json` as recorded). The split supplied above
   * must hash to this before any trace is admitted: a replacement split could otherwise move a test
   * task into dev and learn from it, even though the final evaluation would later reject the freeze.
   */
  canonicalSplitDigest: string;
  allowlist: AdaptationAllowlist;
  /** Recorded live dev evidence, or `null` for the labelled offline preflight. */
  evidence: DevEvidence | null;
  prompts: readonly PromptCandidate[];
  routes: readonly RouteOption[];
  /** Per-task acceptance hashes, so the freeze covers the hidden material too. */
  acceptance: Readonly<Record<string, string>>;
  /** Per-configuration identifiers and their content hashes. */
  configs: Readonly<Record<string, string>>;
  policy: string;
  memorySnapshot: string;
  /** The corpus files this freeze is bound to (checksums.json and split.json, hashed). */
  current: AdaptationSnapshot;
  validateLesson: (lesson: Lesson) => Promise<boolean>;
  measureDev: (candidate: PromptCandidate) => Promise<number>;
  qualityFloor: number;
  capUsd: number;
  now: () => string;
}

export interface VersionedItem {
  kind: 'prompt' | 'lesson' | 'route' | 'tasks' | 'configs' | 'acceptance' | 'memory' | 'policy';
  id: string;
  version: string;
}

export interface BeforeAfter {
  kind: 'prompt' | 'lesson' | 'route' | 'overall';
  id: string;
  before: number | null;
  after: number | null;
  kept: boolean;
  reason: string;
  /** The recorded run id(s) the change rests on; empty in the offline preflight. */
  evidence?: readonly string[];
}

export interface AdaptationFreeze {
  at: string;
  prompts: Readonly<Record<string, string>>;
  lessons: readonly string[];
  routes: readonly string[];
  /** The allowlisted dev task ids, hashed. */
  tasks: string;
  /** The **full** corpus checksum manifest (`checksums.json`), hashed. */
  checksums: string;
  /** The **full** recorded split (`split.json`, dev and test), hashed. */
  split: string;
  configs: string;
  acceptance: string;
  memory: string;
  policy: string;
  /**
   * How this freeze was produced. `offline-preflight` is labelled and is **not final**: it can never
   * authorize a test run. `recorded-dev-evidence` is final only when the evidence hash is present.
   */
  source: 'offline-preflight' | 'recorded-dev-evidence';
  /** Hash of the recorded dev evidence, or null for the offline preflight. */
  evidence: string | null;
  /** True only for a freeze built from recorded dev evidence. */
  final: boolean;
  hash: string;
}

export interface AdaptationPreflight {
  /** The held-out/test campaign is dormant until the owner authorises it. */
  heldOut: 'dormant';
  readyToFreeze: boolean;
  readyForTest: false;
  blockers: readonly string[];
}

export interface AdaptationStep {
  number: number;
  name: string;
  detail: string;
}

export interface AdaptationRun {
  steps: readonly AdaptationStep[];
  collected: number;
  clusters: readonly FailureCluster[];
  lessons: readonly Lesson[];
  droppedLessons: readonly string[];
  refinement: Awaited<ReturnType<typeof refinePrompts>>;
  routing: ReturnType<typeof tuneRouting>;
  versions: readonly VersionedItem[];
  beforeAfter: readonly BeforeAfter[];
  freeze: AdaptationFreeze;
  preflight: AdaptationPreflight;
  log: readonly string[];
}

function version(kind: VersionedItem['kind'], id: string, content: string): VersionedItem {
  return { kind, id, version: sha256(`${kind}:${id}:${content}`) };
}

/**
 * Step 1. Admit a trace only when its trusted identity is in the frozen dev allowlist and the split
 * says dev. Order matters: the split check comes first (a test id is refused even if allowlisted), then
 * the allowlist (an unknown id is refused even if its record claims `split: 'dev'`).
 */
export function admitDevTraces(
  traces: readonly TaskRunRecord[],
  split: RecordedSplit,
  allowlist: AdaptationAllowlist,
): TaskRunRecord[] {
  const allowed = new Set(allowlist.tasks);
  for (const id of allowed) {
    if (split.test.includes(id)) {
      throw new AdaptationGuardError(
        `the frozen dev allowlist (${allowlist.source}) names ${id}, which the recorded split holds out as test`,
      );
    }
  }
  for (const trace of traces) {
    if (corpusOfSet(trace.taskSet) === 'heldout') {
      throw new TrainingGuardError(
        `the adaptation workflow is dev-only: ${trace.taskId} is a held-out task (${trace.taskSet})`,
      );
    }
    if (trace.split !== 'dev' || split.test.includes(trace.taskId)) {
      throw new TrainingGuardError(
        `the adaptation workflow is dev-only: ${trace.taskId} is a test-split task by its trusted identity`,
      );
    }
    if (!allowed.has(trace.taskId)) {
      throw new AdaptationGuardError(
        `unknown task id "${trace.taskId}": it is not in the frozen dev allowlist (${allowlist.source}); ` +
          'a mislabelled or newly invented id is refused rather than learned from',
      );
    }
    // The shared guard is kept too, so a future caller that skips this function cannot bypass it.
    assertNoTestFeedback([trace], split);
  }
  return [...traces];
}

function acceptanceHash(acceptance: Readonly<Record<string, string>>): string {
  return sha256(canonicalJson(Object.entries(acceptance).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
}

export function buildAdaptationFreeze(input: {
  at: string;
  prompts: Readonly<Record<string, string>>;
  lessons: readonly string[];
  routes: readonly string[];
  tasks: string;
  /** Hash of the full `checksums.json` manifest, not only the dev ids. */
  checksums: string;
  /** Hash of the full recorded split (dev and test). */
  split: string;
  configs: Readonly<Record<string, string>>;
  acceptance: Readonly<Record<string, string>>;
  memorySnapshot: string;
  policy: string;
  /** Recorded live dev evidence, or null for the offline preflight. */
  evidence: DevEvidence | null;
}): AdaptationFreeze {
  const base: TrainingFreeze = freezeTraining({
    at: input.at,
    prompts: input.prompts,
    memorySnapshot: input.memorySnapshot,
    policy: input.policy,
  });
  const tasks = sha256(canonicalJson([...input.tasks.split(',').sort()]));
  const configs = sha256(canonicalJson(input.configs));
  const acceptance = acceptanceHash(input.acceptance);
  const routes = sha256(canonicalJson([...input.routes].sort()));
  const lessons = sha256(canonicalJson([...input.lessons].sort()));
  const source = input.evidence === null ? 'offline-preflight' : 'recorded-dev-evidence';
  const evidence = input.evidence === null ? null : sha256(canonicalJson(input.evidence));
  const final = input.evidence !== null;
  const hash = sha256(
    canonicalJson({
      prompts: input.prompts,
      lessons,
      routes,
      tasks,
      checksums: input.checksums,
      split: input.split,
      configs,
      acceptance,
      memory: base.memory,
      policy: base.policy,
      source,
      evidence,
      final,
    }),
  );
  return {
    at: input.at,
    prompts: input.prompts,
    lessons: [...input.lessons].sort(),
    routes: [...input.routes].sort(),
    tasks,
    checksums: input.checksums,
    split: input.split,
    configs,
    acceptance,
    memory: base.memory,
    policy: base.policy,
    source,
    evidence,
    final,
    hash,
  };
}

/** Recompute a freeze's own hash, so a tampered freeze is detected rather than trusted. */
export function freezeHashOf(freeze: AdaptationFreeze): string {
  return sha256(
    canonicalJson({
      prompts: freeze.prompts,
      lessons: sha256(canonicalJson([...freeze.lessons].sort())),
      routes: sha256(canonicalJson([...freeze.routes].sort())),
      tasks: freeze.tasks,
      checksums: freeze.checksums,
      split: freeze.split,
      configs: freeze.configs,
      acceptance: freeze.acceptance,
      memory: freeze.memory,
      policy: freeze.policy,
      source: freeze.source,
      evidence: freeze.evidence,
      final: freeze.final,
    }),
  );
}

/** The corpus files a freeze is bound to, as their current content hashes. */
export interface AdaptationSnapshot {
  /** Hash of the whole `checksums.json` manifest. */
  checksums: string;
  /** Hash of the whole `split.json` (dev and test). */
  split: string;
}

/** Step 7's preflight: a freeze is required, and the held-out campaign stays dormant. */
export function adaptationPreflight(input: {
  freeze: AdaptationFreeze | null;
  split: RecordedSplit;
  allowlist: AdaptationAllowlist;
  /** The corpus as it is now. Supplied, the freeze must match it exactly. */
  current?: AdaptationSnapshot;
}): AdaptationPreflight {
  const blockers: string[] = [];
  if (input.freeze === null) {
    blockers.push('no freeze artifact: run `adapt --confirm-freeze` before any preflight');
  } else {
    if (freezeHashOf(input.freeze) !== input.freeze.hash) {
      blockers.push('the freeze hash does not match its contents: the artifact was edited after it was frozen');
    }
    if (!input.freeze.final || input.freeze.source === 'offline-preflight') {
      blockers.push(
        'the freeze is an offline preflight and cannot authorize a test run: supply recorded dev evidence ' +
          '(`--evidence`) so lessons and prompt/route versions are validated by live development results',
      );
    }
    if (input.current !== undefined) {
      if (input.freeze.checksums !== input.current.checksums) {
        blockers.push('the corpus checksum manifest changed after the freeze: re-freeze before any test run');
      }
      if (input.freeze.split !== input.current.split) {
        blockers.push('the recorded split changed after the freeze: re-freeze before any test run');
      }
    }
  }
  for (const id of input.allowlist.tasks) {
    if (input.split.test.includes(id)) {
      blockers.push(`the allowlist names a test-split task: ${id}`);
    }
  }
  return {
    heldOut: 'dormant',
    readyToFreeze: blockers.length === 0,
    // The test split is never run by this command, and this is a literal, not a default to flip.
    readyForTest: false,
    blockers,
  };
}

/**
 * The gate on a semester live **test** run. It requires all of:
 *   - the run is the test split (a dev run is not gated by this),
 *   - a matching adaptation freeze whose `checksums` and `split` are the current files,
 *   - the owner's explicit authorization, which is the freeze hash itself (not a bare `true`).
 *
 * This function does not run anything. `run` still takes the separate corpus freeze marker and
 * `--confirm-test`; this is the additional adaptation gate, not a replacement for them.
 */
export function authoriseSemesterTest(input: {
  splitName: 'dev' | 'test';
  freeze: AdaptationFreeze | null;
  current: AdaptationSnapshot;
  ownerAuthorization: string | null;
}): { authorised: boolean; reasons: readonly string[] } {
  if (input.splitName !== 'test') {
    return { authorised: true, reasons: ['a dev run is not the test split'] };
  }
  const reasons: string[] = [];
  if (input.freeze === null) {
    reasons.push('no adaptation freeze: pass --adaptation-freeze <freeze.json>');
  } else {
    if (freezeHashOf(input.freeze) !== input.freeze.hash) {
      reasons.push('the adaptation freeze hash does not match its contents');
    }
    if (!input.freeze.final || input.freeze.source === 'offline-preflight' || input.freeze.evidence === null) {
      reasons.push(
        'the adaptation freeze is an offline preflight, not a final freeze: recorded dev evidence is required',
      );
    }
    if (input.freeze.checksums !== input.current.checksums) {
      reasons.push('the adaptation freeze does not match the current checksum manifest');
    }
    if (input.freeze.split !== input.current.split) {
      reasons.push('the adaptation freeze does not match the current recorded split');
    }
    if (input.ownerAuthorization !== input.freeze.hash) {
      reasons.push(
        'the owner authorization is not the freeze hash: pass --owner-authorization <freeze hash> for this exact freeze',
      );
    }
  }
  return { authorised: reasons.length === 0, reasons };
}

/**
 * Validate recorded dev evidence before it can drive anything. Every row must name a task in the frozen
 * allowlist and the run id(s) and timestamp that produced it; a missing run id is a claim without a
 * transcript, and is refused.
 */
export function validateDevEvidence(evidence: DevEvidence, allowlist: AdaptationAllowlist): void {
  const allowed = new Set(allowlist.tasks);
  if (evidence.source.trim() === '') {
    throw new AdaptationGuardError('the dev evidence must name its source');
  }
  const requireRun = (runId: unknown, label: string): void => {
    if (typeof runId !== 'string' || runId.trim() === '') {
      throw new AdaptationGuardError(`the dev evidence row ${label} has no run id; a claim without a transcript is refused`);
    }
  };
  for (const row of evidence.lessonReruns ?? []) {
    if (!allowed.has(row.taskId)) {
      throw new AdaptationGuardError(`dev evidence names ${row.taskId}, which is not in the frozen dev allowlist`);
    }
    if (row.at.trim() === '') {
      throw new AdaptationGuardError(`the lesson rerun for ${row.taskId} has no timestamp`);
    }
    requireRun(row.beforeRunId, `lessonRerun ${row.taskId} before`);
    requireRun(row.afterRunId, `lessonRerun ${row.taskId} after`);
  }
  for (const row of evidence.promptMeasurements ?? []) {
    if (!allowed.has(row.taskId)) {
      throw new AdaptationGuardError(`dev evidence names ${row.taskId}, which is not in the frozen dev allowlist`);
    }
    if (row.candidateId.trim() === '') {
      throw new AdaptationGuardError(`a prompt measurement for ${row.taskId} names no candidate`);
    }
    requireRun(row.runId, `promptMeasurement ${row.candidateId} on ${row.taskId}`);
  }
  for (const row of evidence.routeMeasurements ?? []) {
    if (row.role.trim() === '') {
      throw new AdaptationGuardError('a route measurement names no role');
    }
    if (row.runIds.length === 0) {
      throw new AdaptationGuardError(`the route measurement for ${row.role} names no run id`);
    }
    if (!(row.quality >= 0 && row.quality <= 1)) {
      throw new AdaptationGuardError(`the route measurement for ${row.role} has an invalid quality`);
    }
    if (!(row.costPerTaskUsd >= 0)) {
      throw new AdaptationGuardError(`the route measurement for ${row.role} has an invalid cost`);
    }
  }
}

/** Run the seven steps. Steps 1–6 are executed; step 7 is the preflight, not a test run. */
export async function runAdaptation(request: AdaptationRequest): Promise<AdaptationRun> {
  const log: string[] = [];
  const steps: AdaptationStep[] = [];
  // Identity before admission: the split must be the canonical corpus split, byte-for-byte in its
  // canonical JSON form. A replacement split that puts a test id in dev is refused here, before any
  // trace is read.
  if (sha256(canonicalJson(request.split)) !== request.canonicalSplitDigest) {
    throw new AdaptationGuardError(
      'the split supplied to adaptation is not the canonical corpus split: a replacement split could ' +
        'move a test task into dev before admission',
    );
  }
  if (request.evidence !== null) {
    validateDevEvidence(request.evidence, request.allowlist);
  }
  const promptRows = request.evidence?.promptMeasurements ?? [];
  const lessonRows = request.evidence?.lessonReruns ?? [];
  // The offline preflight's ports keep nothing. With recorded evidence, a lesson is validated only by a
  // same-task rerun that failed before and passed after, and a prompt is measured from its paired rows.
  const validateLesson =
    request.evidence === null
      ? request.validateLesson
      : (lesson: Lesson): Promise<boolean> =>
          Promise.resolve(
            lessonRows.some(
              (row) => lesson.taskIds.includes(row.taskId) && !row.beforePassed && row.afterPassed,
            ),
          );
  const measureDev =
    request.evidence === null
      ? request.measureDev
      : (candidate: PromptCandidate): Promise<number> => {
          const rows = promptRows.filter((row) => row.candidateId === candidate.id);
          return Promise.resolve(
            rows.length === 0 ? 0 : rows.filter((row) => row.afterPassed).length / rows.length,
          );
        };
  const measuredRoutes: RouteOption[] =
    request.routes.length > 0
      ? [...request.routes]
      : (request.evidence?.routeMeasurements ?? []).map((row) => ({
          role: row.role,
          provider: row.provider,
          model: row.model,
          quality: row.quality,
          costPerTaskUsd: row.costPerTaskUsd,
        }));

  // 1. Trace collection.
  const traces = admitDevTraces(request.traces, request.split, request.allowlist);
  steps.push({
    number: 1,
    name: 'trace collection',
    detail: `${String(traces.length)} dev trace(s), every id in the frozen allowlist (${request.allowlist.source})`,
  });
  log.push(`collected ${String(traces.length)} dev trace(s); allowlist ${request.allowlist.source}`);

  // 2. Failure analysis.
  const clusters = clusterFailures(traces);
  steps.push({
    number: 2,
    name: 'failure analysis',
    detail: clusters.map((cluster) => `${cluster.cause}(${String(cluster.count)})`).join(', ') || 'no failure cluster',
  });
  log.push(`clustered failures: ${clusters.map((cluster) => cluster.cause).join(', ') || 'none'}`);

  // 3. Lessons memory growth, validated by a rerun.
  const grown = await growLessons(clusters, validateLesson);
  steps.push({
    number: 3,
    name: 'lessons memory growth',
    detail: `${String(grown.lessons.length)} kept after a rerun, ${String(grown.dropped.length)} dropped`,
  });
  log.push(`lessons kept ${String(grown.lessons.length)}, dropped ${String(grown.dropped.length)}`);

  // 4. Prompt refinement, kept only when dev improves. With recorded evidence, both sides come from
  // the paired rows over the same dev tasks; offline, the before rate is the trace rate and no candidate
  // can improve on it.
  const before =
    promptRows.length > 0
      ? promptRows.filter((row) => row.beforePassed).length / promptRows.length
      : traces.length === 0
        ? 0
        : traces.filter((trace) => trace.outcome === 'succeeded').length / traces.length;
  const refinement = await refinePrompts({
    before,
    candidates: request.prompts,
    measureDev,
  });
  steps.push({
    number: 4,
    name: 'prompt and role refinement',
    detail: refinement.accepted
      ? `kept ${refinement.chosen?.id ?? 'a candidate'}: ${refinement.reason}`
      : `kept none: ${refinement.reason}`,
  });
  log.push(`prompt refinement: ${refinement.reason}`);

  // 5. Routing-policy tuning within the gateway cap.
  const routing = tuneRouting(measuredRoutes, {
    qualityFloor: request.qualityFloor,
    capUsd: request.capUsd,
  });
  steps.push({
    number: 5,
    name: 'routing-policy tuning',
    detail: routing.choices.map((choice) => `${choice.role}=${choice.provider}/${choice.model}`).join(', ') || 'no route',
  });
  log.push(`routing: ${routing.log.join('; ') || 'none'}`);

  // 6. Freeze by hash. The versions are content addresses, so a changed prompt is a new version.
  const promptVersions = Object.fromEntries(
    Object.entries(refinement.prompts).map(([id, hash]) => [id, hash]),
  );
  const chosenPrompts =
    refinement.chosen === null ? {} : { [refinement.chosen.id]: sha256(refinement.chosen.template) };
  const lessonVersions = grown.lessons.map((lesson) => sha256(canonicalJson(lesson)));
  const routeVersions = routing.choices.map((choice) => sha256(canonicalJson(choice)));
  const freeze = buildAdaptationFreeze({
    at: request.now(),
    prompts: { ...promptVersions, ...chosenPrompts },
    lessons: lessonVersions,
    routes: routeVersions,
    tasks: request.allowlist.tasks.join(','),
    checksums: request.current.checksums,
    split: request.current.split,
    configs: request.configs,
    acceptance: request.acceptance,
    memorySnapshot: request.memorySnapshot,
    policy: request.policy,
    evidence: request.evidence,
  });
  const versions: VersionedItem[] = [
    ...request.prompts.map((candidate) => version('prompt', candidate.id, candidate.template)),
    ...grown.lessons.map((lesson, index) => version('lesson', `lesson-${String(index + 1)}`, canonicalJson(lesson))),
    ...routing.choices.map((choice) => version('route', choice.role, canonicalJson(choice))),
    version('tasks', request.allowlist.source, request.allowlist.tasks.join(',')),
    version('configs', 'configs', canonicalJson(request.configs)),
    version('acceptance', 'acceptance', canonicalJson(request.acceptance)),
    version('memory', 'memory', request.memorySnapshot),
    version('policy', 'policy', request.policy),
  ];
  steps.push({
    number: 6,
    name: 'freeze',
    detail: `${String(versions.length)} version(s); freeze ${freeze.hash.slice(0, 16)}`,
  });
  log.push(`freeze ${freeze.hash}`);

  // 7. Preflight — never a test run.
  const preflight = adaptationPreflight({
    freeze,
    split: request.split,
    allowlist: request.allowlist,
    current: request.current,
  });
  steps.push({
    number: 7,
    name: 'preflight',
    detail: `held-out ${preflight.heldOut}; ready to freeze ${String(preflight.readyToFreeze)}; blockers ${String(preflight.blockers.length)}`,
  });

  const beforeAfter: BeforeAfter[] = [
    ...refinement.measured.map((entry) => {
      const rows = promptRows.filter((row) => row.candidateId === entry.id);
      return {
        kind: 'prompt' as const,
        id: entry.id,
        before,
        after: entry.passRate,
        kept: refinement.chosen?.id === entry.id,
        reason:
          refinement.chosen?.id === entry.id
            ? `dev ${String(before)} -> ${String(entry.passRate)}`
            : 'dev did not improve above the before rate',
        evidence: rows.map((row) => row.runId),
      };
    }),
    ...grown.lessons.map((lesson) => {
      const rows = lessonRows.filter(
        (row) => lesson.taskIds.includes(row.taskId) && !row.beforePassed && row.afterPassed,
      );
      return {
        kind: 'lesson' as const,
        id: lesson.taskIds.join(','),
        before: rows.length === 0 ? null : 0,
        after: rows.length === 0 ? null : 1,
        kept: true,
        reason: `validated by re-running ${lesson.taskIds.join(', ')}`,
        evidence: rows.flatMap((row) => [row.beforeRunId, row.afterRunId]),
      };
    }),
    ...routing.choices.map((choice) => {
      const rows = (request.evidence?.routeMeasurements ?? []).filter(
        (row) => row.role === choice.role && row.provider === choice.provider && row.model === choice.model,
      );
      return {
        kind: 'route' as const,
        id: choice.role,
        before: null,
        after: choice.quality,
        kept: true,
        reason: `quality ${String(choice.quality)} at $${String(choice.costPerTaskUsd)}/task`,
        evidence: rows.flatMap((row) => [...row.runIds]),
      };
    }),
  ];

  return {
    steps,
    collected: traces.length,
    clusters,
    lessons: grown.lessons,
    droppedLessons: grown.dropped,
    refinement,
    routing,
    versions,
    beforeAfter,
    freeze,
    preflight,
    log,
  };
}
