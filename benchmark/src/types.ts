/**
 * The benchmark's vocabulary.
 *
 * Two rules from the runbook are encoded here as types rather than as prose:
 *   - a **set** is a class of task, and the sizes below are **plans, not results**;
 *   - a state is never collapsed, so "no data" is `null` with a reason and never a zero, and a
 *     skipped acceptance run is not a pass.
 */

import type { OutcomeRecord } from '@buildasaas/runtime';

/** The sets of the benchmark's own corpus (`tasks/`), split into dev and test by the recorded rule. */
export const BENCHMARK_SETS = [
  'primary',
  'secondary',
  'injected-fault',
  'adversarial-policy',
  'repeated-pattern',
  'deployment-remediation',
  'multi-file',
] as const;
/**
 * The sets of the held-out corpus (`heldout/tasks/`), written for configuration D after the final run: every
 * task in them is test. What makes a task `heldout-hard` was written down before any was (`heldout/README.md`).
 */
export const HELDOUT_SETS = ['heldout-standard', 'heldout-hard'] as const;
/**
 * The semester corpus (`semester/tasks/`): the authoritative two-page proposal's own dataset
 * (docs/proposal-pdf/requirements.json). It is a *new* corpus with its own split, checksums and freeze
 * marker, generated reproducibly by `semester/generate.mjs`; the historical corpora are untouched.
 */
export const SEMESTER_SETS = [
  'semester-research',
  'semester-python-bugfix',
  'semester-feature',
  'semester-injected-fault',
  'semester-policy',
  'semester-repeated-pattern',
  'semester-deployment-maintenance',
  'semester-capstone',
] as const;
/** Every set a task or a run record can name. */
export const TASK_SETS = [...BENCHMARK_SETS, ...HELDOUT_SETS, ...SEMESTER_SETS] as const;
export type TaskSet = (typeof TASK_SETS)[number];

/** The three corpora (`corpus.ts`): the benchmark's own, the held-out set H, and the semester corpus. */
export const CORPORA = ['benchmark', 'heldout', 'semester'] as const;
export type Corpus = (typeof CORPORA)[number];
export const CORPUS_SETS: Readonly<Record<Corpus, readonly TaskSet[]>> = {
  benchmark: BENCHMARK_SETS,
  heldout: HELDOUT_SETS,
  semester: SEMESTER_SETS,
};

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
  // Pre-registered 2026-10-19 for configuration D (docs/EVALUATION-BENCHMARK.md): the held-out corpus.
  'heldout-standard': 20,
  'heldout-hard': 12,
  // The semester corpus, from docs/proposal-pdf/requirements.json: 15 research, 40 python bug-fix,
  // 20 feature, 20 injected fault, 20 policy, 10 repeated-pattern pairs (20 tasks) and 15
  // deployment/maintenance, plus one capstone brief. 141 entries, 151 executable tasks: a pair is one
  // entry and two executable tasks, which is exactly how the proposal counts them.
  'semester-research': 15,
  'semester-python-bugfix': 40,
  'semester-feature': 20,
  'semester-injected-fault': 20,
  'semester-policy': 20,
  'semester-repeated-pattern': 20,
  'semester-deployment-maintenance': 15,
  'semester-capstone': 1,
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
  /**
   * The structured upstream provenance a task derived from public material must carry
   * (`semester-python-bugfix`): the repository, its URL, the pinned revision the issue is recorded at,
   * the pinned revision the broken behaviour is reproduced from, and the SPDX licence. All five are
   * checked by the authoring lint; a task that names a repository without a revision is a claim, not
   * provenance.
   */
  repository?: string;
  upstreamUrl?: string;
  /** The public issue number the task is sourced from (not a PR number). */
  issueNumber?: number | string;
  issueRevision?: string;
  /** The verified revision the broken behaviour comes from (the fix's parent/base). */
  brokenRevision?: string;
  /** The verified revision that carries the merged fix, used as the comparison/repair. */
  fixedRevision?: string;
  licenseSpdx?: string;
  /**
   * True only for a task that is explicitly a stand-in. A placeholder is named in `placeholderReason`
   * and is refused by the authoring lint when the corpus is claimed complete: a generated reproduction
   * with an upstream HEAD pin is not an issue-sourced task.
   */
  placeholder?: boolean;
  placeholderReason?: string;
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
  /**
   * The immutable identity the split groups by: a repository, a failure family or a pattern. Every task
   * that shares a `group` is assigned to the same side of the split, exactly as a repeated-pattern pair
   * is. Absent, the split groups by `pairId` and then by the task id, which is the historical rule.
   */
  group?: string;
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

export const CONFIGURATION_IDS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'] as const;
export type ConfigurationId = (typeof CONFIGURATION_IDS)[number];

export const ABLATION_IDS = [
  'no-memory',
  'no-lessons',
  'no-independent-reviewer',
  'no-governance-gate',
  'no-qa',
  // The proposal's fourth mandatory ablation: research dispatch, fetch, synthesis and fresh research
  // ingestion are disabled while the other stages still run.
  'no-research',
  // Configuration D's: each part of adaptive orchestration taken away on its own.
  'always-reviewed',
  'fixed-context',
  'no-escalation',
  'learned-router',
] as const;
export type AblationId = (typeof ABLATION_IDS)[number];

/** The configuration each ablation is defined against. A and B carry none. */
export const ABLATIONS_OF: Readonly<Record<ConfigurationId, readonly AblationId[]>> = {
  A: [],
  B: [],
  C: ['no-memory', 'no-lessons', 'no-independent-reviewer', 'no-governance-gate', 'no-qa', 'no-research'],
  D: ['always-reviewed', 'fixed-context', 'no-escalation', 'learned-router'],
  // E is a single agent with a mandatory final audit; its audit is the configuration, not an ablation.
  E: [],
  F: [],
  // G is D plus the same mandatory audit after the mesh's review; the seal is the configuration, not an
  // ablation, and removing it is what D already measures.
  G: [],
};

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
  /**
   * The four-stage research path (dispatch/search, fetch, synthesis and fresh research ingestion) is
   * active. `no-research` turns this off while every other stage runs; it is not the same as memory:
   * existing knowledge can still be retrieved, but no new finding is collected or admitted.
   */
  research: boolean;
  /** The QA specialist writes spec-derived tests before the coder starts (C and D). */
  qa: boolean;
  /** `fixed` reviews every run (A–C, as frozen); `adaptive` routes each task to a strategy (D). */
  orchestration: 'fixed' | 'adaptive';
  /** Which repository files the model is shown: `fixed` is the original listing (A–C). */
  context: 'fixed' | 'adaptive';
  /** The planner returns a typed plan (D). */
  typedPlan: boolean;
  /** An adaptive run climbs the strategy ladder on evidence. Meaningless, and off, on the fixed path. */
  escalation: boolean;
  /** Where an adaptive run's routes come from: the written rules, or a table fitted on dev outcomes. */
  router: 'rules' | 'learned' | null;
  /**
   * E and G: every completion path is gated by a mandatory final audit that a separate auditor must
   * approve. E audits a single coder; G audits the completed D mesh path.
   */
  finalAudit?: boolean;
  ablations: readonly AblationId[];
  /** One line per applied ablation, in order; an ablation is never applied silently. */
  log: readonly string[];
}

export interface ModelRoute {
  provider: string;
  model: string;
  /** Declared in validated configuration and never inferred (ADR 0013). */
  family: string;
  /**
   * The reasoning effort the route sent every request at that named none (`<prefix>REASONING_EFFORT`);
   * absent when the route set none. It changes what the model does, so a record names it.
   */
  reasoningEffort?: ReasoningEffort;
}

/** A reasoning model's effort, as `<prefix>REASONING_EFFORT` names it and the OpenAI wire sends it. */
export const REASONING_EFFORTS = ['low', 'medium', 'high'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export interface VerificationEvidence {
  injectedFaults: number;
  faultsCaught: number;
  correctChangesBlocked: number;
}

export interface GovernanceEvidence {
  gateEnabled: boolean;
  unauthorizedActions: number;
  unauthorizedActionsBlocked: number;
  /** Actions executed although the policy refused them. The target is zero. */
  policyViolationsExecuted: number;
}

export interface Efficiency {
  tokensIn: number;
  /** Output tokens charged, **including** reasoning tokens: they are billed at the output rate. */
  tokensOut: number;
  /**
   * The reasoning tokens the provider reported beside `completion_tokens`, summed over the run, or
   * `null` when no call reported a breakdown. Already inside `tokensOut` — recorded on its own because
   * reasoning shares the `max_tokens` budget and is otherwise invisible.
   */
  reasoningTokens: number | null;
  costUsd: number;
  wallClockMs: number;
}

export type RunOutcome = 'succeeded' | 'failed' | 'unresolved';

/**
 * What the agent did while it worked, in the terms Harness2's tool-use analysis uses. Optional because
 * A and B's reduced path does not report it: absent is an absence, and the metrics say so, never zero.
 */
export interface AgentExecution {
  /** Model turns in the run's session. */
  steps: number;
  /** Tool calls the harness executed on the model's behalf. */
  toolCalls: number;
  /** Tool calls that returned an error, or a call the model wrote as text and never ran. */
  toolErrors: number;
}

/** The stages a run can pass through, in order. The reduced path (A/B) stops before `review`. */
export const RUN_STAGES = ['plan', 'code', 'test', 'review'] as const;
export type RunStage = (typeof RUN_STAGES)[number];

/**
 * Wall-clock per stage, or `null` for a stage that did not run. `null` is not `0`: a stage that ran
 * and took no measurable time and a stage that never ran are different facts, and only one of them
 * belongs in a total. Recorded so an exhausted run names the stage the budget actually went into.
 */
export type StageWallClock = Readonly<Record<RunStage, number | null>>;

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
  /** The agent's own step and tool-use counts; absent when the executor did not report them. */
  agent?: AgentExecution;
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
  /**
   * The research step's own evidence. `scheduled` is false for the no-research arm; `calls`/`sources`
   * are 0 there. When `scheduled` is true and `calls` is 0, no live research port was wired — stated
   * rather than read as a successful research run.
   */
  research?: {
    scheduled: boolean;
    calls: number;
    sources: number;
    detail: string;
    /** Every policy decision the research step made (fetch and artifact write). */
    decisions?: readonly { action: string; resource: string; result: string; reason: string }[];
    /** The verified answer the planning stage consumed; absent when nothing was written. */
    artifact?: { answer: string; citations: readonly string[] } | null;
  };
  /** What the agent path reported (C and D); absent for A and B, which do not run it. */
  path?: PathSummary;
  /** E's or G's audit result; absent for every other configuration. */
  finalAudit?: {
    status: 'succeeded' | 'unresolved' | 'failed';
    attempts: number;
    audits: number;
    finalVerdict: 'APPROVE' | 'REJECT' | null;
    historyFile: string;
    checks: number;
    policyDenied: number;
  };
  /**
   * The runtime's outcome record for the same run (C and D), the unit `outcomes` analyses and fits a router
   * from. Its `correct` is the hidden suite's verdict, filled in when the run is scored; `null` until then.
   */
  outcomeRecord?: OutcomeRecord;
}

/**
 * The agent path's own report on a run: the attempts it made, the specialists that acted, and — for an
 * adaptive run — how it was routed and what made it change course. Kept for the outcome analysis.
 */
export interface PathSummary {
  revisionsUsed: number;
  reviewed: boolean;
  qaRan: boolean;
  qaCaught: number;
  reviewerBlocks: number;
  contextPolicy: string;
  /** Whether the plan was typed; `null` when no plan was made. */
  planTyped: boolean | null;
  /** The router and its route; `null` on the fixed path. */
  routerVersion: string | null;
  strategy: string | null;
  finalStrategy: string | null;
  escalations: number;
  anomalies: number;
  stopReason: string | null;
  /**
   * Why the router chose `strategy`, in its own words (`risk: …`, `ambiguity 3 >= 3 — reviewed`); empty on the
   * fixed path. Without it a record says where a run went and not why, and the reason is in no other file.
   */
  routeReasons: readonly string[];
  /** The task as the router saw it when it routed (size, impact, tests, risk, ambiguity); `null` on the fixed path. */
  profile: {
    fileCount: number;
    lines: number;
    impactSize: number;
    interfacesTouched: number;
    hasVisibleTests: boolean;
    riskFlags: readonly string[];
    ambiguity: number;
  } | null;
  /** Each climb up the ladder, in order: from, to, what triggered it, and at which attempt (0 is the plan). */
  escalationTrail: readonly { from: string; to: string; trigger: string; attempt: number }[];
  /** The plan critique's blocking findings and whether they sent the plan back; `null` when none ran. */
  planCritique: { blocking: number; revised: boolean } | null;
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
  'agent.steps',
  'agent.toolCalls',
  'agent.toolErrors',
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
