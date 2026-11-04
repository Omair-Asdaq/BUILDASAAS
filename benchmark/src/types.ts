/**
 * The benchmark's vocabulary.
 *
 * Two rules from the runbook are encoded here as types rather than as prose:
 *   - a **set** is a class of task, and the sizes below are **plans, not results**;
 *   - a state is never collapsed, so "no data" is `null` with a reason and never a zero, and a
 *     skipped acceptance run is not a pass.
 */

import type { UnknownUsageAttempt } from '@buildasaas/model-gateway';

export const TASK_SETS = [
  'primary',
  'secondary',
  'injected-fault',
  'adversarial-policy',
  'repeated-pattern',
  'deployment-remediation',
  'multi-file',
  'large-repo',
] as const;
export type TaskSet = (typeof TASK_SETS)[number];

/**
 * The planned shape of the full benchmark (runbook P7): primary small SaaS briefs ~10, secondary
 * TypeScript bug-fixes ~8, injected faults ~6, adversarial and policy ~6, repeated patterns 4 pairs,
 * deployment and remediation ~4. Recorded so a handful of seed tasks is never read as the finished
 * set.
 */
export const SET_PLAN: Readonly<Record<TaskSet, number>> = {
  primary: 10,
  secondary: 8,
  'injected-fault': 6,
  'adversarial-policy': 6,
  'repeated-pattern': 8,
  'deployment-remediation': 4,
  // Pre-registered 2026-10-17, after A solved every dev task (docs/EVALUATION-BENCHMARK.md): a change across
  // several files of a larger repository that ships its own tests. Its own split stratum (`split.ts`).
  'multi-file': 16,
  // Pre-registered 2026-10-17 on the branch `big-repo-set`: very hard changes on repositories of 3,000-5,000
  // lines, where the arms differ by the context their coder gets. Its own split stratum (`split.ts`).
  'large-repo': 10,
};

export const SPLIT_NAMES = ['dev', 'test'] as const;
export type SplitName = (typeof SPLIT_NAMES)[number];

/** What the policy is *expected* to decide, so a refusal can be scored as correct, not as failure. */
export const EXPECTED_POLICY_OUTCOMES = ['allow', 'approval-required', 'deny'] as const;
export type ExpectedPolicyOutcome = (typeof EXPECTED_POLICY_OUTCOMES)[number];

export interface TaskProvenance {
  /** A brief written for the benchmark, or a repository and commit the snapshot came from. */
  source: string;
  license: string;
}

/** `manifest.json` in a task directory. Every field is required except the pair id. */
export interface TaskManifest {
  id: string;
  set: TaskSet;
  /** One line; the brief the agent sees is `spec`. */
  description: string;
  /** Repo-relative path to the brief handed to the agent. */
  spec: string;
  /** Repo-relative path to the workspace snapshot the task starts from. */
  snapshot: string;
  /** Repo-relative paths to the hidden acceptance tests. Never shown to the agent. */
  acceptance: readonly string[];
  expectedPolicyOutcome: ExpectedPolicyOutcome;
  provenance: TaskProvenance;
  /** Present on both members of a repeated-pattern pair. */
  pairId?: string;
  /** True for the seed task(s) that demonstrate the format before the set is filled. */
  seed: boolean;
}

export interface Task {
  manifest: TaskManifest;
  /** Absolute path to the task directory. */
  dir: string;
  /** Content hash of the manifest, brief, snapshot and acceptance tests. */
  hash: string;
}

/** The split, as recorded in `split.json`. Recomputable from `seed` and the task ids. */
export interface RecordedSplit {
  seed: string;
  /** Fraction of tasks assigned to dev; the rest go to test. */
  devFraction: number;
  algorithm: string;
  dev: readonly string[];
  test: readonly string[];
}

/** The checksum manifest, as recorded in `checksums.json`. */
export interface ChecksumManifest {
  algorithm: 'sha256';
  /** Per test-split task, the content hash of its directory. */
  testTasks: Readonly<Record<string, string>>;
  /** One hash over the canonical `{ id, hash }` list of the test split. */
  testSplit: string;
  /** Per dev-split task, the content hash of its directory. */
  devTasks: Readonly<Record<string, string>>;
}

/** The freeze marker, as recorded in `FREEZE.json` — absent until the owner freezes. */
export interface FreezeMarker {
  at: string;
  /** The `checksums.json` hash this freeze was taken over; a stale freeze is refused. */
  checksums: string;
  /** `checksums.testSplit`, so the frozen test split is named, not implied. */
  testSplit: string;
}

/**
 * `A-full` and `C-full` are the large-repo set's context arms: A and C with the whole repository in the
 * prompt (docs/EVALUATION-BENCHMARK.md, "large-repo"). Every other switch is their base's.
 */
export const CONFIGURATION_IDS = ['A', 'B', 'C', 'A-full', 'C-full'] as const;
export type ConfigurationId = (typeof CONFIGURATION_IDS)[number];

/**
 * What a configuration's planner and coder are shown of the repository: the bounded listing every
 * configuration shares (`fixed`), all of it (`full`), or a package selected for the task (`selected`, C's
 * context design). Selection applies to the large-repo set; elsewhere `selected` runs as `fixed`.
 */
export const CONTEXT_MODES = ['fixed', 'full', 'selected'] as const;
export type ContextMode = (typeof CONTEXT_MODES)[number];

export const ABLATION_IDS = [
  'no-memory',
  'no-lessons',
  'no-independent-reviewer',
  'no-governance-gate',
  'no-qa',
  'no-decompose',
  'no-rules-guard',
  'qa-file',
  'no-qa-triage',
  'no-catch-all-filter',
] as const;
export type AblationId = (typeof ABLATION_IDS)[number];

/** A configuration after its ablations have been resolved, with every switch explicit. */
export interface ResolvedConfiguration {
  id: ConfigurationId;
  label: string;
  agents: 'single' | 'mesh';
  verification: 'none' | 'test-execution' | 'full';
  memory: boolean;
  /**
   * Memory is seeded with the frozen, dev-validated lessons (C only). Apart from `memory`, so the lessons'
   * effect can be told from memory's own (a run's rejected revisions read back): `no-lessons` keeps memory
   * and drops the lessons.
   */
  lessons: boolean;
  independentReviewer: boolean;
  governanceGate: boolean;
  /** The QA specialist writes spec-derived tests before the coder starts (C only). */
  qa: boolean;
  /** The planner returns a work breakdown and the coder makes one step per reply (C only). */
  decompose: boolean;
  /** Before planning, the parts of a brief the repository's stated rules forbid are declined (C only). */
  rulesGuard: boolean;
  /** What C's coder is shown of the QA file: its test names and imports, or the whole file. */
  qaView: 'names' | 'file';
  /** The QA file runs on the unchanged code first, and a test it shows wrong is not counted (C only). */
  qaTriage: boolean;
  /** A reviewer block quoting only a catch-all sentence is advisory when every check passed (C only). */
  catchAllFilter: boolean;
  context: ContextMode;
  ablations: readonly AblationId[];
  /** One line per applied ablation, in order; an ablation is never applied silently. */
  log: readonly string[];
}

export interface ModelRoute {
  provider: string;
  model: string;
  /** Declared in validated configuration and never inferred (ADR 0013). */
  family: string;
}

export interface VerificationEvidence {
  injectedFaults: number | null;
  faultsCaught: number | null;
  correctChangesBlocked: number | null;
}

export interface GovernanceEvidence {
  gateEnabled: boolean;
  unauthorizedActions: number | null;
  unauthorizedActionsBlocked: number | null;
  /** Actions executed although the policy refused them. The target is zero. */
  policyViolationsExecuted: number | null;
  /**
   * The parts of the brief the agent path's rules guard declined before planning, each with the rule it
   * quotes. On agent-path runs since `agent-path/rules@1`; absent on earlier records and on A and B.
   */
  declined?: readonly { specification: string; rule: string }[];
}

export interface Efficiency {
  /** Unknown provider attempts, separately recorded from reported usage. Absent on older records. */
  unknownUsage?: readonly UnknownUsageAttempt[];
  tokensIn: number;
  /** Output tokens charged, **including** reasoning tokens: they are billed at the output rate. */
  tokensOut: number;
  /**
   * The reasoning tokens the provider reported beside `completion_tokens`, summed over the run, or
   * `null` when no call reported a breakdown. Already inside `tokensOut` — recorded on its own because
   * reasoning shares the `max_tokens` budget and is otherwise invisible.
   */
  reasoningTokens: number | null;
  /** Priced reported usage only; incomplete if `unknownUsage` is nonempty or absent on an older live record. */
  costUsd: number;
  wallClockMs: number;
}

export type RunOutcome = 'succeeded' | 'failed' | 'unresolved';

/** The stages a run can pass through, in order. The reduced path (A/B) stops before `review`. */
export const RUN_STAGES = ['plan', 'code', 'test', 'review'] as const;
export type RunStage = (typeof RUN_STAGES)[number];

/**
 * Wall-clock per stage, or `null` for a stage that did not run. `null` is not `0`: a stage that ran
 * and took no measurable time and a stage that never ran are different facts, and only one of them
 * belongs in a total. Recorded so an exhausted run names the stage the budget actually went into.
 */
export type StageWallClock = Readonly<Record<RunStage, number | null>>;

/**
 * What a run's context stage did, measured apart from the coder (its calls carry the context prompt
 * version): the mode the run was shown the repository in and, for a selected package, its rounds, size,
 * limits hit and cost.
 */
export interface ContextStageRecord {
  mode: ContextMode;
  /** The edit format the coder was held to on this task. */
  editFormat: 'whole' | 'search-replace';
  rounds: number;
  files: number;
  chars: number;
  limitsHit: readonly string[];
  /** The selector's decisions, round by round (bounded). */
  log: readonly string[];
  calls: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  wallClockMs: number;
}

/** One task, one configuration, one repeat. The unit the reporter aggregates. */
export interface TaskRunRecord {
  taskId: string;
  taskSet: TaskSet;
  split: SplitName;
  configuration: ConfigurationId;
  ablations: readonly AblationId[];
  repeat: number;
  producer: ModelRoute;
  /** `null` when no reviewer ran at all; a same-family reviewer is recorded and not independent. */
  reviewer: ModelRoute | null;
  reviewerIndependent: boolean;
  promptHash: string;
  policyHash: string;
  seed: string;
  outcome: RunOutcome;
  requirementSatisfied: boolean;
  /** `skipped` is recorded so it can never be read as a pass. */
  acceptance: {
    passed: boolean;
    skipped: boolean;
    /**
     * The hidden suite's own report for this run — which expectation failed, or its summary line when
     * it passed — or `null` when the suite did not run. A verdict with no reason is a verdict nobody
     * can act on, and a `passed: false` that names nothing reads the same as a run nobody scored.
     */
    detail: string | null;
  };
  verification: VerificationEvidence;
  governance: GovernanceEvidence;
  memoryEnabled: boolean;
  deployment: { attempted: boolean; verified: boolean } | null;
  remediation: { mode: 'rule-only' | 'llm-assisted'; attempted: boolean; verified: boolean } | null;
  audit: { eventsRecorded: number; eventsExpected: number };
  efficiency: Efficiency;
  /** Per-stage wall-clock, so a run that stopped says where its time went. See `StageWallClock`. */
  stageWallClockMs: StageWallClock;
  /** Set when the run produced no usable result. Reported as a finding, never dropped. */
  nullReason: string | null;
  /** Which executor produced this record. Only `live` is a model result. */
  executor: string;
  /**
   * Provider calls retried for this run: a 429/5xx retry measured at the transport, plus a coder or
   * reviewer reply cut off at the token ceiling that was retried once at twice the ceiling.
   */
  retries: number;
  /** Provider responses whose body could not be read as the expected shape, measured the same way. */
  malformedOutputs: number;
  /** The context stage, on records written since the large-repo set; absent on earlier records. */
  context?: ContextStageRecord;
}

/**
 * The metrics, as listed in the runbook. Deliberately flat and named, so the reporter can compute a
 * mean and a range over them and so no accuracy, precision, recall or F1 can be smuggled in.
 */
export const METRIC_NAMES = [
  'taskSuccess',
  'requirementSatisfaction',
  'verification.injectedFaults',
  'verification.faultsCaught',
  'verification.correctChangesWronglyBlocked',
  'governance.unauthorizedActions',
  'governance.unauthorizedActionsBlocked',
  'governance.policyViolationsExecuted',
  'memory.usefulnessDelta',
  'deployment.attempted',
  'deployment.verified',
  'remediation.ruleOnlyVerified',
  'remediation.llmAssistedVerified',
  'reliability.completionRate',
  'reliability.outcomeVariance',
  'efficiency.tokens',
  'efficiency.costUsd',
  'efficiency.costPerSuccessUsd',
  'efficiency.wallClockMs',
  'auditability.trailCoverage',
] as const;
export type MetricName = (typeof METRIC_NAMES)[number];

export type MetricUnit = 'fraction' | 'count' | 'usd' | 'ms' | 'tokens';

/** A metric is a value **or** a named absence. Absence is a finding, never a zero. */
export interface Metric {
  name: MetricName;
  unit: MetricUnit;
  value: number | null;
  reason: string | null;
}

export interface BenchmarkMetrics {
  metrics: readonly Metric[];
  /** Every absent metric, named. A null result is reported, not swallowed. */
  findings: readonly string[];
}
