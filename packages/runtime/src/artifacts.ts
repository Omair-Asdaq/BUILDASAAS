import { createHash } from 'node:crypto';

import type { CheckResult } from './agent-path.js';
import type { ContextManifest } from './context/select.js';

/**
 * What one stage of the agent path hands the next, as a versioned artifact with a validating reader.
 *
 * Until 2026-10-19 the handoff was a prose plan and an in-memory session: the coder read whatever the
 * planner wrote, nothing checked its shape, and a redelivered job that lost the session sent the coder
 * off with `plan: ''` and the reviewer a diff in which every file was "added". An artifact is checked when
 * it is produced, recorded when a store is wired, and re-read on resume only when it still describes the
 * run: a plan made for another specification, or a build whose plan has changed, is never reused.
 */
export const ARTIFACT_VERSION = 1;

export interface PlanStep {
  text: string;
  files: string[];
}

export interface PlanArtifact {
  kind: 'plan';
  v: typeof ARTIFACT_VERSION;
  /**
   * `false` when the planner's reply could not be read as the typed shape — even after one repair — and
   * the prose was kept as it came. An untyped plan is said to be one, never passed off as structured.
   */
  typed: boolean;
  /** The plan as the coder reads it: the rendered typed plan, or the prose. */
  text: string;
  conventions: string[];
  steps: PlanStep[];
  filesToChange: string[];
  acceptanceCriteria: string[];
  openQuestions: string[];
  /** The specification this plan was made for. A plan for another specification is never resumed. */
  specHash: string;
  /**
   * Who wrote the plan the coder builds from. `'model'` is the planner's own reply; `'human'` is an
   * `edit-plan` decision, where the operator's text is the plan verbatim and the planner was not called.
   * The flag exists because the guarantee changed: a human-authored plan is **not** re-checked against
   * the specification by the model, so a later reader must be able to tell the two apart.
   */
  authoredBy?: 'model' | 'human';
  /** How many times a human sent an earlier plan back before this one: 0 for a first draft. */
  revisions?: number;
  /** What the planner was shown, when the path selected context rather than rendering everything. */
  context?: ContextManifest;
}

export interface BuildFile {
  path: string;
  /** The baseline's content, or `null` for a file the candidate added. */
  before: string | null;
  after: string;
}

export interface BuildArtifact {
  kind: 'build';
  v: typeof ARTIFACT_VERSION;
  attempt: number;
  summary: string;
  /** Each file the candidate wrote, with its baseline content, so a lost session can rebuild the baseline. */
  files: BuildFile[];
  checks: CheckResult[];
  passed: boolean;
  qa: CheckResult | null;
  /** What this candidate is known not to do: failing or skipped checks, dropped writes. */
  knownLimitations: string[];
  /** The hash of the plan artifact this build followed, or `null` when it followed none. */
  upstream: string | null;
  /** What the coder was shown for this attempt, when context selection was active. */
  context?: ContextManifest;
  /** What the QA specialist was shown, when it wrote tests for this run. */
  qaContext?: ContextManifest;
}

/**
 * A deployable image built from the run's reviewed workspace. `digest` is the image id content
 * digest; `contextDigest` makes a rebuild of a changed tree distinguishable from a repeat.
 */
export interface ImageArtifact {
  kind: 'image';
  v: typeof ARTIFACT_VERSION;
  imageRef: string;
  digest: string;
  contextDigest: string;
  releaseId: string;
  target: { projectId: string; service: string; environment: string };
  verificationRef: string;
  /** The build artifact hash the review judged. */
  upstream: string;
}

export interface VerificationArtifact {
  kind: 'verification';
  v: typeof ARTIFACT_VERSION;
  accepted: boolean;
  independent: boolean;
  family: string;
  findings: string[];
  detail: string;
  /** The hash of the build artifact this verdict is about. */
  upstream: string;
}

/**
 * What the research path found, frozen **before** it fetches anything.
 *
 * A search result is not reproducible: the same query tomorrow finds different pages. So the record is
 * written once, in the `discover` stage, and the `collect` stage reads it back rather than searching
 * again — a redelivered job fetches the same sources the artifact names, and an operator reading the run
 * later sees exactly what the agent searched for and what it chose, which no re-run can reconstruct.
 *
 * It also carries what was rejected, with the reason: a run that found nothing and a run that found
 * twenty pages all excluded by a domain filter are different facts, and the Sources tab shows both.
 */
export interface ResearchDiscoveryAttempt {
  provider: string;
  ok: boolean;
  /** Why the provider failed, when it did. A fallback after a failure is recorded, never silent. */
  error: string | null;
  resultCount: number;
}

export interface ResearchDiscoveryQuery {
  query: string;
  category: string;
  rationale: string;
}

export interface ResearchDiscoveryCandidate {
  url: string;
  title: string;
  host: string;
  category: string;
  rank: number;
  status: 'included' | 'excluded' | 'duplicate';
  /** Why it was not used, when it was not: duplicate, a filter, the per-host cap, the source cap. */
  reason: string | null;
  query: string;
  provider: string;
}

export interface ResearchDiscoverySource {
  id: string;
  url: string;
  category: string;
  reliability: number;
  /** The query that surfaced it, so a source is traceable to the search that found it. */
  query: string;
  rank: number;
  provider: string;
}

export interface ResearchDiscoveryArtifact {
  kind: 'research-discovery';
  v: typeof ARTIFACT_VERSION;
  generatedAt: string;
  goal: string;
  market: string;
  mode: 'auto' | 'supplied' | 'mixed';
  /** The provider that supplied the included results, or `null` when none did. */
  provider: string | null;
  attempts: ResearchDiscoveryAttempt[];
  queries: ResearchDiscoveryQuery[];
  candidates: ResearchDiscoveryCandidate[];
  sources: ResearchDiscoverySource[];
  coverage: { covered: string[]; missing: string[] };
  /** How many gap rounds were run after the first (0 or 1 in phase 1). */
  rounds: number;
  /** What the discovery did, in one sentence, for the stage detail. */
  detail: string;
}

/** One source's fetch outcome. A failure keeps the exact reason the fetcher gave, never "unreadable". */
export interface ResearchSourceOutcome {
  id: string;
  url: string;
  category: string;
  outcome: 'read' | 'failed' | 'duplicate';
  reason: string | null;
  characters: number;
  /** How many verified records were extracted from this page. */
  evidence: number;
  reliability: number;
}

export interface ResearchFindingQuote {
  quote: string;
  url: string | null;
}

export interface ResearchFinding {
  title: string;
  score: number;
  mentions: number;
  severity: number;
  sources: string[];
  quotes: ResearchFindingQuote[];
}

/**
 * What a research run learned, as the Sources tab reads it: the query plan and provider attempts from
 * the discovery artifact, plus the per-source fetch outcomes, the verified findings, and the gate.
 */
export interface ResearchReportArtifact {
  kind: 'research-report';
  v: typeof ARTIFACT_VERSION;
  generatedAt: string;
  goal: string;
  market: string;
  sources: ResearchSourceOutcome[];
  findings: ResearchFinding[];
  extraction: {
    records: number;
    unsupported: number;
    malformed: number;
    truncated: number;
    failed: string[];
  };
  gate: { evidenceComplete: boolean; unsourced: number };
  coverage: { covered: string[]; missing: string[] };
  rubricVersion: string;
  grouping: string;
}

/**
 * The provenance chain from research to the build specification: which research run, which ranked
 * opportunities, which concept was selected, which requirement ids the specification produced and which
 * architecture components carry them, bound to the exact brief an operator approved by its digest.
 *
 * It is machine-readable on purpose: the handoff from Concept through Specification and Architecture to
 * Build is otherwise only prose in the brief, which a verifier cannot check. This artifact is the chain.
 */
export interface ProductHandoffArtifact {
  kind: 'product-handoff';
  v: typeof ARTIFACT_VERSION;
  generatedAt: string;
  researchRunId: string;
  productId: string;
  goal: string;
  market: string;
  /** The ranked opportunities the selected concept was drawn from (ids, in rank order). */
  opportunityIds: string[];
  /** The selected concept, or `null` when none survived the hard filters (the top problem seeded it). */
  concept: { id: string; title: string; opportunityId: string; tamUsd: number } | null;
  /** One entry per requirement in the approved brief, with the source URLs its evidence came from. */
  requirements: { id: string; text: string; evidenceUrls: string[] }[];
  /** The architecture scaffold over those requirement ids, and its own gate (reported, not verification). */
  architecture: { componentIds: string[]; requirementIds: string[]; gate: Record<string, boolean> };
  /** `sha256` of the exact brief the operator approved. */
  briefDigest: string;
  /** The operation the operator approved, so the artifact names the approval it rests on. */
  operation: string;
}

export type StageArtifact =
  | PlanArtifact
  | BuildArtifact
  | VerificationArtifact
  | ImageArtifact
  | ResearchDiscoveryArtifact
  | ResearchReportArtifact
  | ProductHandoffArtifact;
export type ArtifactKind = StageArtifact['kind'];
export type ArtifactOf<K extends ArtifactKind> = Extract<StageArtifact, { kind: K }>;

/**
 * Where a run's artifacts are kept. Structural, so the worker can satisfy it with its event log; the
 * in-memory one below is the fake beside it.
 */
export interface ArtifactStore {
  append(runId: string, artifact: StageArtifact): Promise<void>;
  /** The newest artifact of `kind` recorded for the run, or `null`. */
  latest<K extends ArtifactKind>(runId: string, kind: K): Promise<ArtifactOf<K> | null>;
}

export class InMemoryArtifactStore implements ArtifactStore {
  private readonly byRun = new Map<string, StageArtifact[]>();

  append(runId: string, artifact: StageArtifact): Promise<void> {
    const list = this.byRun.get(runId) ?? [];
    // Stored as it would be by a durable store: a copy, so a later mutation by the caller is not seen.
    list.push(JSON.parse(JSON.stringify(artifact)) as StageArtifact);
    this.byRun.set(runId, list);
    return Promise.resolve();
  }

  latest<K extends ArtifactKind>(runId: string, kind: K): Promise<ArtifactOf<K> | null> {
    const found = [...(this.byRun.get(runId) ?? [])]
      .reverse()
      .find((artifact): artifact is ArtifactOf<K> => artifact.kind === kind);
    return Promise.resolve(found ?? null);
  }

  all(runId: string): readonly StageArtifact[] {
    return this.byRun.get(runId) ?? [];
  }
}

/** JSON with object keys sorted at every level, so equal values hash equally. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function artifactHash(artifact: StageArtifact): string {
  return sha256(canonicalJson(artifact));
}

export function specHash(spec: string): string {
  return sha256(spec);
}

/** What the planner is asked to return when the plan is typed. */
export const PLAN_JSON_INSTRUCTION = [
  'Return ONLY a JSON object of the shape',
  '{"conventions": string[], "steps": [{"text": string, "files": string[]}], "filesToChange": string[],',
  ' "acceptanceCriteria": string[], "openQuestions": string[]}.',
  '"conventions" states what the repository already uses (language and module format, test framework,',
  'declared packages). "steps" are ordered; each names the repository files it touches. "filesToChange"',
  'lists every file you expect to create or change, as repository paths. "acceptanceCriteria" restates,',
  'as checkable statements, what the specification requires. "openQuestions" names anything the',
  'specification leaves undecided that the implementation must decide; leave it empty when nothing is.',
  'No prose outside the JSON.',
].join('\n');

const MAX_LIST = 60;
const MAX_ITEM_CHARS = 2_000;

function stringList(value: unknown, what: string): string[] | string {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    return `${what} is not a list`;
  }
  if (value.length > MAX_LIST) {
    return `${what} has ${String(value.length)} entries (at most ${String(MAX_LIST)})`;
  }
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') {
      return `${what} holds a non-string entry`;
    }
    const trimmed = entry.trim();
    if (trimmed !== '') {
      out.push(trimmed.slice(0, MAX_ITEM_CHARS));
    }
  }
  return out;
}

/** The JSON object in a reply, or why there is none. Never throws: the caller decides what a miss means. */
function jsonObjectIn(text: string): Record<string, unknown> | string {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) {
    return 'the reply holds no JSON object';
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch (error) {
    return `the reply is not valid JSON: ${(error as Error).message}`;
  }
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : 'the reply is JSON but not an object';
}

/** A repository path as a plan names it: forward slashes, no leading `./`. */
function planPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * The planner's reply read as a typed plan, or the reason it cannot be. A plan must have at least one step
 * with text; every list is bounded, and paths are normalised so they compare with workspace paths.
 */
export function parsePlanArtifact(
  text: string,
  spec: string,
): { artifact: PlanArtifact } | { error: string } {
  const parsed = jsonObjectIn(text);
  if (typeof parsed === 'string') {
    return { error: parsed };
  }
  const conventions = stringList(parsed.conventions, 'conventions');
  const filesToChange = stringList(parsed.filesToChange, 'filesToChange');
  const acceptanceCriteria = stringList(parsed.acceptanceCriteria, 'acceptanceCriteria');
  const openQuestions = stringList(parsed.openQuestions, 'openQuestions');
  for (const list of [conventions, filesToChange, acceptanceCriteria, openQuestions]) {
    if (typeof list === 'string') {
      return { error: list };
    }
  }
  if (!Array.isArray(parsed.steps) || parsed.steps.length === 0) {
    return { error: 'steps is missing or empty' };
  }
  if (parsed.steps.length > MAX_LIST) {
    return {
      error: `steps has ${String(parsed.steps.length)} entries (at most ${String(MAX_LIST)})`,
    };
  }
  const steps: PlanStep[] = [];
  for (const [index, raw] of parsed.steps.entries()) {
    const step = (raw ?? {}) as { text?: unknown; files?: unknown };
    if (typeof step.text !== 'string' || step.text.trim() === '') {
      return { error: `step ${String(index + 1)} has no text` };
    }
    const files = stringList(step.files, `step ${String(index + 1)} files`);
    if (typeof files === 'string') {
      return { error: files };
    }
    steps.push({ text: step.text.trim().slice(0, MAX_ITEM_CHARS), files: files.map(planPath) });
  }
  const typed: Omit<PlanArtifact, 'text'> = {
    kind: 'plan',
    v: ARTIFACT_VERSION,
    typed: true,
    conventions: conventions as string[],
    steps,
    filesToChange: [...new Set((filesToChange as string[]).map(planPath))],
    acceptanceCriteria: acceptanceCriteria as string[],
    openQuestions: openQuestions as string[],
    specHash: specHash(spec),
    authoredBy: 'model',
  };
  return { artifact: { ...typed, text: renderPlan(typed) } };
}

/** A prose plan kept as it came, said to be untyped. */
export function untypedPlan(text: string, spec: string): PlanArtifact {
  return {
    kind: 'plan',
    v: ARTIFACT_VERSION,
    typed: false,
    text,
    conventions: [],
    steps: [],
    filesToChange: [],
    acceptanceCriteria: [],
    openQuestions: [],
    specHash: specHash(spec),
    authoredBy: 'model',
  };
}

/**
 * A plan the **operator** wrote, kept verbatim. `typed: false`, because nothing was read out of it as a
 * shape: there was no planner reply at all, so every list the typed shape carries is empty and the text
 * is the whole plan. `authoredBy: 'human'` is what tells a later reader that the consistency guarantee
 * changed — this plan was not checked against the specification by a model, because the point of the
 * option is that the human's text is authoritative.
 */
export function humanPlan(text: string, spec: string, revisions: number): PlanArtifact {
  return {
    kind: 'plan',
    v: ARTIFACT_VERSION,
    typed: false,
    text,
    conventions: [],
    steps: [],
    filesToChange: [],
    acceptanceCriteria: [],
    openQuestions: [],
    specHash: specHash(spec),
    authoredBy: 'human',
    revisions,
  };
}

/** A typed plan as the coder reads it. */
export function renderPlan(plan: Omit<PlanArtifact, 'text'>): string {
  const bullets = (items: readonly string[]): string[] => items.map((item) => `- ${item}`);
  return [
    ...(plan.conventions.length === 0 ? [] : ['Conventions:', ...bullets(plan.conventions), '']),
    'Steps:',
    ...plan.steps.map(
      (step, index) =>
        `${String(index + 1)}. ${step.text}${step.files.length === 0 ? '' : ` (files: ${step.files.join(', ')})`}`,
    ),
    ...(plan.filesToChange.length === 0
      ? []
      : ['', `Files to change: ${plan.filesToChange.join(', ')}`]),
    ...(plan.acceptanceCriteria.length === 0
      ? []
      : ['', 'Acceptance criteria:', ...bullets(plan.acceptanceCriteria)]),
    ...(plan.openQuestions.length === 0
      ? []
      : ['', 'Open questions:', ...bullets(plan.openQuestions)]),
  ].join('\n');
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isContextEntry(value: unknown): boolean {
  const entry = (value ?? {}) as Record<string, unknown>;
  return (
    typeof entry.path === 'string' &&
    typeof entry.reason === 'string' &&
    typeof entry.chars === 'number' &&
    typeof entry.truncated === 'boolean'
  );
}

function isContextManifest(value: unknown): boolean {
  const manifest = (value ?? {}) as Record<string, unknown>;
  return (
    typeof manifest.policy === 'string' &&
    typeof manifest.policyVersion === 'string' &&
    typeof manifest.stage === 'string' &&
    typeof manifest.budgetChars === 'number' &&
    typeof manifest.usedChars === 'number' &&
    Array.isArray(manifest.included) &&
    manifest.included.every(isContextEntry) &&
    Array.isArray(manifest.omitted) &&
    manifest.omitted.every((entry) => {
      const omitted = (entry ?? {}) as Record<string, unknown>;
      return typeof omitted.path === 'string' && typeof omitted.reason === 'string';
    })
  );
}

function optionalContext(record: Record<string, unknown>, name: string): boolean {
  return record[name] === undefined || isContextManifest(record[name]);
}

/**
 * `authoredBy` and `revisions` were added after the first plan artifacts were written, so an artifact
 * without them is still one this version understands — but one that *has* them must have them right: a
 * malformed author would be read as if it said something about who wrote the plan.
 */
function optionalAuthorship(record: Record<string, unknown>): boolean {
  const author = record.authoredBy;
  const revisions = record.revisions;
  return (
    (author === undefined || author === 'model' || author === 'human') &&
    (revisions === undefined || (typeof revisions === 'number' && Number.isInteger(revisions) && revisions >= 0))
  );
}

function isCheck(value: unknown): value is CheckResult {
  const check = (value ?? {}) as Record<string, unknown>;
  return (
    typeof check.name === 'string' &&
    (check.status === 'passed' || check.status === 'failed' || check.status === 'skipped') &&
    typeof check.detail === 'string'
  );
}

/**
 * A stored artifact read back, or `null` when it is not one this version understands. A store is
 * outside the path (an event log, a file), so what comes back is checked rather than cast.
 */
export function readArtifact(value: unknown): StageArtifact | null {
  if (value === null || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (record.v !== ARTIFACT_VERSION) {
    return null;
  }
  switch (record.kind) {
    case 'plan':
      return typeof record.typed === 'boolean' &&
        typeof record.text === 'string' &&
        isStringArray(record.conventions) &&
        Array.isArray(record.steps) &&
        record.steps.every(
          (step) =>
            typeof (step as PlanStep | null)?.text === 'string' &&
            isStringArray((step as PlanStep).files),
        ) &&
        isStringArray(record.filesToChange) &&
        isStringArray(record.acceptanceCriteria) &&
        isStringArray(record.openQuestions) &&
        typeof record.specHash === 'string' &&
        optionalContext(record, 'context') &&
        optionalAuthorship(record)
        ? (record as unknown as PlanArtifact)
        : null;
    case 'build':
      return typeof record.attempt === 'number' &&
        typeof record.summary === 'string' &&
        Array.isArray(record.files) &&
        record.files.every((file) => {
          const entry = (file ?? {}) as Record<string, unknown>;
          return (
            typeof entry.path === 'string' &&
            (entry.before === null || typeof entry.before === 'string') &&
            typeof entry.after === 'string'
          );
        }) &&
        Array.isArray(record.checks) &&
        record.checks.every(isCheck) &&
        typeof record.passed === 'boolean' &&
        (record.qa === null || isCheck(record.qa)) &&
        isStringArray(record.knownLimitations) &&
        (record.upstream === null || typeof record.upstream === 'string') &&
        optionalContext(record, 'context') &&
        optionalContext(record, 'qaContext')
        ? (record as unknown as BuildArtifact)
        : null;
    case 'verification':
      return typeof record.accepted === 'boolean' &&
        typeof record.independent === 'boolean' &&
        typeof record.family === 'string' &&
        isStringArray(record.findings) &&
        typeof record.detail === 'string' &&
        typeof record.upstream === 'string'
        ? (record as unknown as VerificationArtifact)
        : null;
    case 'image':
      return typeof record.imageRef === 'string' &&
        typeof record.digest === 'string' &&
        /^[0-9a-f]{64}$/.test(record.digest) &&
        typeof record.contextDigest === 'string' &&
        typeof record.releaseId === 'string' &&
        typeof record.target === 'object' &&
        record.target !== null &&
        typeof (record.target as Record<string, unknown>).projectId === 'string' &&
        typeof (record.target as Record<string, unknown>).service === 'string' &&
        typeof (record.target as Record<string, unknown>).environment === 'string' &&
        typeof record.verificationRef === 'string' &&
        typeof record.upstream === 'string'
        ? (record as unknown as ImageArtifact)
        : null;
    case 'research-discovery':
      return isResearchDiscoveryArtifact(record)
        ? (record as unknown as ResearchDiscoveryArtifact)
        : null;
    case 'research-report':
      return isResearchReportArtifact(record)
        ? (record as unknown as ResearchReportArtifact)
        : null;
    case 'product-handoff':
      return isProductHandoffArtifact(record)
        ? (record as unknown as ProductHandoffArtifact)
        : null;
    default:
      return null;
  }
}

/** The provenance chain's own shape: a stored chain is only read back if every link is present. */
function isProductHandoffArtifact(record: Record<string, unknown>): boolean {
  const concept = (record.concept ?? null) as Record<string, unknown> | null;
  const architecture = (record.architecture ?? {}) as Record<string, unknown>;
  const gate = (architecture.gate ?? {}) as Record<string, unknown>;
  return (
    typeof record.generatedAt === 'string' &&
    typeof record.researchRunId === 'string' &&
    typeof record.productId === 'string' &&
    typeof record.goal === 'string' &&
    typeof record.market === 'string' &&
    isStringArray(record.opportunityIds) &&
    (concept === null ||
      (typeof concept.id === 'string' &&
        typeof concept.title === 'string' &&
        typeof concept.opportunityId === 'string' &&
        typeof concept.tamUsd === 'number')) &&
    Array.isArray(record.requirements) &&
    record.requirements.every((entry) => {
      const requirement = (entry ?? {}) as Record<string, unknown>;
      return (
        typeof requirement.id === 'string' &&
        typeof requirement.text === 'string' &&
        isStringArray(requirement.evidenceUrls)
      );
    }) &&
    isStringArray(architecture.componentIds) &&
    isStringArray(architecture.requirementIds) &&
    Object.values(gate).every((value) => typeof value === 'boolean') &&
    typeof record.briefDigest === 'string' &&
    typeof record.operation === 'string'
  );
}

function isCoverage(value: unknown): boolean {
  const coverage = (value ?? {}) as Record<string, unknown>;
  return isStringArray(coverage.covered) && isStringArray(coverage.missing);
}

function isResearchDiscoveryArtifact(record: Record<string, unknown>): boolean {
  return (
    typeof record.generatedAt === 'string' &&
    typeof record.goal === 'string' &&
    typeof record.market === 'string' &&
    (record.mode === 'auto' || record.mode === 'supplied' || record.mode === 'mixed') &&
    (record.provider === null || typeof record.provider === 'string') &&
    Array.isArray(record.attempts) &&
    record.attempts.every((entry) => {
      const attempt = (entry ?? {}) as Record<string, unknown>;
      return (
        typeof attempt.provider === 'string' &&
        typeof attempt.ok === 'boolean' &&
        (attempt.error === null || typeof attempt.error === 'string') &&
        typeof attempt.resultCount === 'number'
      );
    }) &&
    Array.isArray(record.queries) &&
    record.queries.every((entry) => {
      const query = (entry ?? {}) as Record<string, unknown>;
      return (
        typeof query.query === 'string' &&
        typeof query.category === 'string' &&
        typeof query.rationale === 'string'
      );
    }) &&
    Array.isArray(record.candidates) &&
    record.candidates.every((entry) => {
      const candidate = (entry ?? {}) as Record<string, unknown>;
      return (
        typeof candidate.url === 'string' &&
        typeof candidate.title === 'string' &&
        typeof candidate.host === 'string' &&
        typeof candidate.category === 'string' &&
        typeof candidate.rank === 'number' &&
        (candidate.status === 'included' ||
          candidate.status === 'excluded' ||
          candidate.status === 'duplicate') &&
        (candidate.reason === null || typeof candidate.reason === 'string') &&
        typeof candidate.query === 'string' &&
        typeof candidate.provider === 'string'
      );
    }) &&
    Array.isArray(record.sources) &&
    record.sources.every((entry) => {
      const source = (entry ?? {}) as Record<string, unknown>;
      return (
        typeof source.id === 'string' &&
        typeof source.url === 'string' &&
        typeof source.category === 'string' &&
        typeof source.reliability === 'number' &&
        typeof source.query === 'string' &&
        typeof source.rank === 'number' &&
        typeof source.provider === 'string'
      );
    }) &&
    isCoverage(record.coverage) &&
    typeof record.rounds === 'number' &&
    typeof record.detail === 'string'
  );
}

function isResearchReportArtifact(record: Record<string, unknown>): boolean {
  const gate = (record.gate ?? {}) as Record<string, unknown>;
  const extraction = (record.extraction ?? {}) as Record<string, unknown>;
  return (
    typeof record.generatedAt === 'string' &&
    typeof record.goal === 'string' &&
    typeof record.market === 'string' &&
    Array.isArray(record.sources) &&
    record.sources.every((entry) => {
      const source = (entry ?? {}) as Record<string, unknown>;
      return (
        typeof source.id === 'string' &&
        typeof source.url === 'string' &&
        typeof source.category === 'string' &&
        (source.outcome === 'read' || source.outcome === 'failed' || source.outcome === 'duplicate') &&
        (source.reason === null || typeof source.reason === 'string') &&
        typeof source.characters === 'number' &&
        typeof source.evidence === 'number' &&
        typeof source.reliability === 'number'
      );
    }) &&
    Array.isArray(record.findings) &&
    record.findings.every((entry) => {
      const finding = (entry ?? {}) as Record<string, unknown>;
      return (
        typeof finding.title === 'string' &&
        typeof finding.score === 'number' &&
        typeof finding.mentions === 'number' &&
        typeof finding.severity === 'number' &&
        isStringArray(finding.sources) &&
        Array.isArray(finding.quotes) &&
        finding.quotes.every((quote) => {
          const entryQuote = (quote ?? {}) as Record<string, unknown>;
          return (
            typeof entryQuote.quote === 'string' &&
            (entryQuote.url === null || typeof entryQuote.url === 'string')
          );
        })
      );
    }) &&
    typeof extraction.records === 'number' &&
    typeof extraction.unsupported === 'number' &&
    typeof extraction.malformed === 'number' &&
    typeof extraction.truncated === 'number' &&
    isStringArray(extraction.failed) &&
    typeof gate.evidenceComplete === 'boolean' &&
    typeof gate.unsourced === 'number' &&
    isCoverage(record.coverage) &&
    typeof record.rubricVersion === 'string' &&
    typeof record.grouping === 'string'
  );
}

/**
 * The baseline a build was measured from, rebuilt from the current files: each file the build wrote is
 * put back to its `before` (removed when it was added). `null` when the workspace no longer holds the
 * build — some file differs from what the build wrote — because then the build does not describe it.
 */
export function baselineFromBuild(
  current: ReadonlyMap<string, string>,
  build: BuildArtifact,
): Map<string, string> | null {
  if (build.files.some((file) => current.get(file.path) !== file.after)) {
    return null;
  }
  const baseline = new Map(current);
  for (const file of build.files) {
    if (file.before === null) {
      baseline.delete(file.path);
    } else {
      baseline.set(file.path, file.before);
    }
  }
  return baseline;
}
