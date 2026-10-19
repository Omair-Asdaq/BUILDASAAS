import { createHash } from 'node:crypto';

import type { CheckResult } from './agent-path.js';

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

export type StageArtifact = PlanArtifact | BuildArtifact | VerificationArtifact;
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
        typeof record.specHash === 'string'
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
        (record.upstream === null || typeof record.upstream === 'string')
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
    default:
      return null;
  }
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
