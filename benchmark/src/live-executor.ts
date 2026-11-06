import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { InMemoryKnowledgeStore, MemoryGovernor, lessonItem } from '@buildasaas/memory';
import type { Lesson } from '@buildasaas/memory';

import {
  AnthropicAdapter,
  DefaultModelGateway,
  InMemoryCostLedger,
  OpenAiAdapter,
  ProviderCostCaps,
  TokenBudget,
  guardedTransport,
  isDroppedConnection,
  routeKey,
} from '@buildasaas/model-gateway';
import type {
  CallHeadroom,
  CompletionRequest,
  CompletionResult,
  CostLedger,
  HttpResponse,
  ModelCallEntry,
  ModelGateway,
  ProviderCostBudget,
  ProviderId,
  RouteKey,
  Transport,
  UnknownUsageAttempt,
} from '@buildasaas/model-gateway';
import { DockerSandboxRunner } from '@buildasaas/sandbox';
import type { SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';
import {
  AGENT_PATH_PROMPT_VERSIONS,
  CONTEXT_PROMPT_VERSION,
  FULL_CONTEXT,
  FileWorkspace,
  MAX_WORK_STEPS,
  StageOutcome,
  agentPathCodePrompt,
  agentPathPlanPrompt,
  buildAgentPath,
  checkFailureReason,
  isTestPath,
  parseCodeReply,
  readWorkspace,
  renderWorkspaceContext,
  resolveReply,
  truncatedReply,
} from '@buildasaas/runtime';
import type {
  AcceptancePort,
  AgentPathCheck,
  AgentPathQa,
  AgentPathDeps,
  Authorizer,
  CheckResult,
  ContextReport,
  DeclinedPart,
  EditFormat,
  PathModelSlot,
  ReasoningEffort,
  StageContext,
  WorkspacePort,
} from '@buildasaas/runtime';

import { sha256 } from './hash.js';
import { openScoreRootToContainer, writeScoreRoot } from './discriminating.js';
import type { Executor, RunInput } from './executors.js';
import { RUN_STAGES } from './types.js';
import type {
  ConfigurationId,
  ContextMode,
  ContextStageRecord,
  ResolvedConfiguration,
  RunStage,
  StageWallClock,
  Task,
  TaskRunRecord,
} from './types.js';

/** The executor label a real run carries. The reporter treats exactly this label as a model result. */
export const LIVE_EXECUTOR = 'live';

/**
 * The prompt versions the agent path uses; part of a record's `promptHash`. Read from the runtime, never
 * copied: a copy said `code@1` after the coder's prompt became `code@2`, so a record would have named a
 * prompt that did not run.
 */
export const LIVE_PROMPT_VERSIONS = [
  AGENT_PATH_PROMPT_VERSIONS.plan,
  AGENT_PATH_PROMPT_VERSIONS.code,
  AGENT_PATH_PROMPT_VERSIONS.review,
  AGENT_PATH_PROMPT_VERSIONS.qa,
  AGENT_PATH_PROMPT_VERSIONS.codeEdits,
  AGENT_PATH_PROMPT_VERSIONS.context,
  AGENT_PATH_PROMPT_VERSIONS.rules,
  AGENT_PATH_PROMPT_VERSIONS.breakdown,
] as const;

/**
 * The image this repository builds from `benchmark/acceptance/`, and the one a hidden acceptance suite
 * runs in unless `LIVE_ACCEPTANCE_IMAGE` names another.
 *
 * A hidden test imports `vitest` and is TypeScript, and the sandbox runs an image with no network and a
 * read-only rootfs, so the suite can only run in an image that already contains a runner. The harness
 * self-test fails if this tag drifts from the build script in `benchmark/package.json`.
 */
export const ACCEPTANCE_IMAGE = 'buildasaas-acceptance:2';

/**
 * The **default** `max_tokens` for a live completion; a run overrides it with `LIVE_AGENT_MAX_TOKENS`.
 *
 * The adapter's default of 1024 is spent entirely on a reasoning model's reasoning — measured: at 1024,
 * `deepseek/deepseek-v4-flash` returned `finish_reason: 'length'` with an empty `content` and 4288
 * characters of `reasoning_content`, so the planner read an empty plan. Reasoning and the payload share
 * this one ceiling, and a coder returns whole files, so the default is 32768: measured 16384 was not
 * enough for a whole-file payload plus the reasoning that produced it (the reply came back
 * `Unterminated string in JSON at position 2633`).
 */
export const LIVE_MAX_TOKENS = 32_768;

/**
 * The **default** request timeout a live run gets; a run overrides it with `LIVE_REQUEST_TIMEOUT_MS`. The
 * guarded transport defaults to 30s, which aborts a reasoning call long before it answers — measured: 6
 * of 9 pilot runs failed with "The operation was aborted due to timeout". A reasoning model at 8192
 * max_tokens needs room to finish. It has to grow with `LIVE_AGENT_MAX_TOKENS`: measured on the
 * multi-file dev tasks (L25), the coder streamed about 160 tokens a second, so a 32,768-token call needs
 * more than 180 s, and 2 of A's 5 runs ended on this timeout rather than on their code.
 */
export const LIVE_REQUEST_TIMEOUT_MS = 180_000;

/**
 * The guarded transport a live run uses, with a reasoning-sized timeout rather than the 30s default.
 * Exported because the capstone (`capstone.ts`) is the second entry point that may call a model, and it
 * must reach the network through this same guarded transport rather than one of its own.
 */
export function liveTransport(timeoutMs: number = LIVE_REQUEST_TIMEOUT_MS): Transport {
  return guardedTransport({ timeoutMs });
}

/**
 * The ceiling one hidden acceptance run gets, in milliseconds. `LIVE_ACCEPTANCE_TIMEOUT_MS` overrides it.
 *
 * The sandbox runner would otherwise apply its own 60 s default, which is a fact about the runner rather
 * than a decision this harness made, and a suite killed at that ceiling must be a **failure**: a run
 * whose acceptance never finished has not passed, and a timeout reported as anything else would read as
 * a pass with a slow suite.
 */
export const ACCEPTANCE_TIMEOUT_MS = 300_000;

/** One model behind one vendor, as configuration — never inferred (ADR 0013). */
export interface LiveRoute {
  provider: ProviderId;
  model: string;
  family: string;
  apiKey: string;
  baseUrl: string;
  /**
   * The published rate for this exact model, in USD per million tokens. Required, never defaulted:
   * unpriced calls have unknown cost, which cannot be compared as a numeric benchmark result.
   */
  inputPerMillion: number;
  outputPerMillion: number;
  /** The provider's prompt-cache input rate (`<prefix>PRICE_CACHED_IN`), when it publishes one. */
  cachedInputPerMillion?: number;
}

/** The budget every configuration gets through the gateway. */
export interface LiveBudget {
  maxTokens: number;
  /** The USD ceiling per route. One value, so no configuration is given more room than another. */
  capUsd: number;
}

/**
 * One policy decision, as the run's own authorizer made it. The capstone turns a stream of these into a
 * timeline; a benchmark run records none of them, because a decision that is not printed anywhere is
 * still a decision the policy made, and the record already carries its effect.
 */
export interface PolicyObservation {
  actor: string;
  action: string;
  resource: string;
  result: ReturnType<Authorizer['authorize']>['result'];
  reason: string;
  /** The decision's own timestamp, as the authorizer made it. */
  at: string;
}

export interface LiveExecutorOptions {
  /** Per-run workspaces live under `<root>/runs/<runKey>/workspace`. */
  root: string;
  /** The image every check and the acceptance run execute in. */
  image: string;
  /** Build/typecheck/lint/… — run inside the run's workspace and required to exit zero. */
  checks: readonly AgentPathCheck[];
  maxRevisions: number;
  /**
   * The `max_tokens` every live completion gets. Reasoning tokens are charged against it, so a
   * whole-file payload and the reasoning that produced it have to fit in the same number. Defaults to
   * {@link LIVE_MAX_TOKENS}; `LIVE_AGENT_MAX_TOKENS` supplies it for a real run.
   */
  maxTokens?: number;
  coder: LiveRoute;
  /**
   * Absent is not an error at load: A and B review nothing. It is required by exactly the
   * configurations whose review stage is *independent*, and that is refused before any call.
   */
  reviewer?: LiveRoute | undefined;
  budget: LiveBudget;
  /** The command the hidden acceptance suite runs, after the executor has returned. */
  acceptanceCommand: readonly string[];
  /** Defaults to the image this repository builds; a snapshot with its own toolchain names its own. */
  acceptanceImage?: string;
  /** The ceiling one acceptance run gets. Defaults to {@link ACCEPTANCE_TIMEOUT_MS}; a timeout fails. */
  acceptanceTimeoutMs?: number;
  /**
   * The timeout one model request gets on the real transport. Defaults to {@link LIVE_REQUEST_TIMEOUT_MS};
   * `LIVE_REQUEST_TIMEOUT_MS` supplies it for a real run. One value for every configuration.
   */
  requestTimeoutMs?: number;
  /** Injected in every test: a deterministic fake. Defaults to the SSRF-guarded real transport. */
  transport?: Transport;
  /**
   * The explicit flag the real network transport requires. Without it, an executor built with no
   * `transport` is refused before the first call, so safety does not depend on every test remembering
   * to inject a fake: `loadLiveRun` is the one live entry point and it sets this; nothing else does.
   */
  allowRealNetwork?: boolean;
  runner?: SandboxRunner;
  /** Wired only when supplied; the record states whether memory actually ran. */
  memory?: AgentPathDeps['memory'];
  /** The QA specialist a configuration with QA uses (`QA_DEFAULTS` unless `LIVE_QA_COMMAND` says otherwise). */
  qa?: AgentPathQa;
  /**
   * The frozen, validated lessons a configuration with memory starts every run from (`LIVE_LESSONS`).
   * Each run gets a **fresh** store seeded with them, so nothing one run writes reaches another: the
   * repeats stay independent, and no test-split outcome can feed back into memory.
   */
  lessons?: readonly Lesson[];
  /**
   * Wired only when supplied: an exhausted revision loop hands the decision to a human here instead of
   * deciding for one. Absent — which is how every benchmark run runs — the loop declares `unresolved`.
   */
  approvals?: AgentPathDeps['approvals'];
  /**
   * Wired only when supplied: every policy decision this run makes is reported as it is made. The
   * capstone prints them; with this absent the run's own records are unchanged.
   */
  observePolicyDecision?: (observation: PolicyObservation) => void;
  now?: () => number;
}

export interface AcceptanceScore {
  passed: boolean;
  skipped: boolean;
  detail: string;
}

export interface ScoreRequest {
  task: Task;
  record: TaskRunRecord;
}

/**
 * The hidden acceptance suite, applied **after** the executor has returned. It is a separate seam on
 * purpose: the executor (and therefore every prompt, completion and workspace it produces) cannot
 * reach the answer key, because the answer key is copied in by a different step at a different time.
 */
export type Scorer = (request: ScoreRequest) => Promise<AcceptanceScore>;

/** Counts the gateway's provider calls, the retries among them, and the malformed bodies. */
export interface CallCounters {
  calls: number;
  retries: number;
  malformedOutputs: number;
}

/**
 * A transport wrapper that measures what the gateway does, without the gateway having to report it.
 * A `429`/`5xx` response that is followed by another call is a retry; a body that is not a JSON object
 * (or that fails to parse) is a malformed output. Both are counted where they happen.
 */
export function countingTransport(inner: Transport, counters: CallCounters): Transport {
  let previousWasRetryable = false;
  return async (url, init) => {
    if (previousWasRetryable) {
      counters.retries += 1;
    }
    counters.calls += 1;
    let response: HttpResponse;
    try {
      response = await inner(url, init);
    } catch (error) {
      // The gateway retries a dropped connection like a 5xx, so the next call is that retry.
      previousWasRetryable = isDroppedConnection(error);
      throw error;
    }
    let parsed: Promise<unknown> | undefined;
    const parse = (): Promise<unknown> => (parsed ??= response.json());
    previousWasRetryable = response.status === 429 || response.status >= 500;
    return {
      ok: response.ok,
      status: response.status,
      json: async () => {
        let value: unknown;
        try {
          value = await parse();
        } catch (error) {
          counters.malformedOutputs += 1;
          throw error;
        }
        if (typeof value !== 'object' || value === null) {
          counters.malformedOutputs += 1;
        }
        return value;
      },
      text: () => response.text(),
    };
  };
}

/** Where a live run keeps its model exchanges, beside its workspace: one JSON object per line. */
export const TRANSCRIPT_FILE = 'transcript.jsonl';

/** One model exchange as a run's transcript keeps it: the request body and the reply, never a header. */
export interface TranscriptEntry {
  /** Milliseconds since the run started. */
  atMs: number;
  /** The HTTP status, or `null` when the call threw before any response (a timeout, a reset). */
  status: number | null;
  request: unknown;
  reply: unknown;
  /** Why the call threw, when it did. */
  error?: string;
}

/**
 * A transport wrapper that keeps every exchange of a run, so a run that did not pass can be read
 * afterwards — which check failed on each attempt, what the reviewer found — instead of only that the
 * revision bound ran out. Only the request **body** and the parsed reply are kept, never a header: the
 * key travels in a header.
 */
export function recordingTransport(
  inner: Transport,
  entries: TranscriptEntry[],
  elapsedMs: () => number,
): Transport {
  return async (url, init) => {
    let request: unknown = init.body ?? null;
    try {
      request = init.body === undefined ? null : (JSON.parse(init.body) as unknown);
    } catch {
      // Kept as the raw text: a body that is not JSON is still what was sent.
    }
    let response: HttpResponse;
    try {
      response = await inner(url, init);
    } catch (error) {
      // A call that never answered is the one most worth reading afterwards: a timed-out call that left
      // no line is how a silently skipped QA step went unseen in L24.
      entries.push({
        atMs: elapsedMs(),
        status: null,
        request,
        reply: null,
        error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      });
      throw error;
    }
    const entry: TranscriptEntry = { atMs: elapsedMs(), status: response.status, request, reply: null };
    entries.push(entry);
    let parsed: Promise<unknown> | undefined;
    return {
      ok: response.ok,
      status: response.status,
      json: () =>
        (parsed ??= response.json().then((value) => {
          entry.reply = value;
          return value;
        })),
      text: async () => {
        const text = await response.text();
        entry.reply = text;
        return text;
      },
    };
  };
}

/**
 * The budget every configuration gets through the gateway. The configuration id is deliberately **not**
 * an input: A, B and C are bounded identically, so a bigger budget for C cannot be read as a better C.
 * Both role gateways of one run share this object, so a run's total (plan → revisions → review) is
 * bounded by it rather than each stage getting its own ceiling.
 */
export function runBudget(options: {
  budget: LiveBudget;
  coder: LiveRoute;
  reviewer: LiveRoute;
}): { tokenBudget: TokenBudget; providerCaps: ProviderCostBudget } {
  const caps: Partial<Record<RouteKey, number>> = {
    [routeKey(options.coder.provider, options.coder.model)]: options.budget.capUsd,
    [routeKey(options.reviewer.provider, options.reviewer.model)]: options.budget.capUsd,
  };
  return {
    tokenBudget: new TokenBudget(options.budget.maxTokens),
    providerCaps: new ProviderCostCaps(caps),
  };
}

/**
 * An intentionally empty acceptance port. The runtime treats this as skipped and cannot accept it.
 */
export class NoAcceptance implements AcceptancePort {
  results(): Promise<readonly CheckResult[]> {
    return Promise.resolve([]);
  }
}

/**
 * Re-run the public checks as visible verification during the agent path. These are not the hidden
 * scoring suite and are not independent of the first check pass. The independent scorer runs later.
 */
export class VisibleCheckAcceptance implements AcceptancePort {
  constructor(private readonly runner: SandboxRunner, private readonly image: string,
    private readonly workspace: string, private readonly checks: readonly AgentPathCheck[]) {}

  async results(beforeCase?: () => void, options?: { signal?: AbortSignal }): Promise<readonly CheckResult[]> {
    const results: CheckResult[] = [];
    for (const check of this.checks) {
      beforeCase?.();
      const result = await this.runner.run({ image: this.image, workspace: this.workspace,
        command: [...check.command], ...(options?.signal === undefined ? {} : { signal: options.signal }) });
      results.push({ name: `visible-recheck:${check.name}`,
        status: !result.timedOut && result.exitCode === 0 ? 'passed' : 'failed',
        detail: result.timedOut ? `${check.name} timed out` : result.exitCode === 0
          ? 'visible check passed again; hidden acceptance has not run' : checkFailureReason(result) });
    }
    return results;
  }
}

function adapterFor(route: LiveRoute, transport: Transport): OpenAiAdapter | AnthropicAdapter {
  return route.provider === 'anthropic'
    ? new AnthropicAdapter({ apiKey: route.apiKey, baseUrl: route.baseUrl, transport })
    : new OpenAiAdapter({ apiKey: route.apiKey, baseUrl: route.baseUrl, transport });
}

/**
 * One route's model as a plain completion port, budgeted like a run (`LiveBudget`), for the work around
 * a pass that is not a scored run — drafting a lesson from a failure. What it spends, and whether the
 * provider answered without reporting usage, is returned on every call, so the caller can put both on
 * the pass ledger: a draft whose usage was unknown is not a free draft.
 */
export function routeModel(
  route: LiveRoute,
  budget: LiveBudget,
  maxTokens: number,
): {
  complete(prompt: string): Promise<{
    text: string;
    costUsd: number;
    unknownUsage: readonly UnknownUsageAttempt[];
  }>;
} {
  const ledger = new InMemoryCostLedger();
  const gateway = gatewayFor(
    route,
    liveTransport(),
    runBudget({ budget, coder: route, reviewer: route }),
    ledger,
    maxTokens,
  );
  return {
    complete: async (prompt) => {
      // Read the unknown attempts this call added, not the ledger's whole history: a later draft must
      // not be charged again for an earlier one's unknown usage.
      const before = ledger.unknownUsage.length;
      const result = await gateway.complete({
        tier: 'L',
        prompt,
        temperature: 0,
        responseFormat: { type: 'json_object' },
      });
      if (result.costUsd === null) throw new Error('benchmark model cost is unknown');
      return {
        text: result.text,
        costUsd: result.costUsd,
        unknownUsage: ledger.unknownUsage.slice(before),
      };
    },
  };
}

function gatewayFor(
  route: LiveRoute,
  transport: Transport,
  budget: { tokenBudget: TokenBudget; providerCaps: ProviderCostBudget },
  ledger: CostLedger,
  maxTokens: number,
): ModelGateway {
  return new DefaultModelGateway({
    providers: { [route.provider]: adapterFor(route, transport) },
    routes: { L: [{ provider: route.provider, model: route.model }] },
    // This route's own published rate. Without it `computeCost` records 0 and the report would claim
    // the run was free.
    pricing: [
      {
        provider: route.provider,
        model: route.model,
        inputPerMillion: route.inputPerMillion,
        outputPerMillion: route.outputPerMillion,
        ...(route.cachedInputPerMillion === undefined
          ? {}
          : { cachedInputPerMillion: route.cachedInputPerMillion }),
      },
    ],
    defaultMaxTokens: maxTokens,
    budget: budget.tokenBudget,
    providerCaps: budget.providerCaps,
    ledger,
  });
}

/** A stage context for a direct invocation; the span is discarded — the benchmark keeps no trace. */
function context(runId: string, stageKey: string): StageContext {
  const span = { setAttribute: (): void => undefined };
  return { runId, stageKey, params: {}, span: span as unknown as StageContext['span'] };
}

/** The allow-everything authorizer the `no-governance-gate` ablation means, and it says so. */
const AUTHORISE_ALL: Authorizer = {
  authorize: () => ({
    result: 'allow',
    reason: 'no governance gate: every action is executed unauthorised',
    at: new Date().toISOString(),
  }),
};

/**
 * The authorizer the gate turns on: only the actions the agent path actually performs.
 *
 * Exported so the capstone can ask the *same* allowlist about an action the path never performs, and
 * show the refusal branch rather than asserting it exists.
 */
const GATED_ACTIONS = ['read', 'write', 'sandbox_exec', 'model_call'] as const;

export function createGatedAuthorizer(): Authorizer {
  const allowed: ReadonlySet<string> = new Set(GATED_ACTIONS);
  return {
    authorize: (request) =>
      allowed.has(request.action)
        ? { result: 'allow', reason: 'action is on the allowlist', at: new Date().toISOString() }
        : {
            result: 'deny',
            reason: `action '${request.action}' is not on the allowlist`,
            at: new Date().toISOString(),
          },
  };
}

/**
 * The run's reasoning tokens, summed over the calls that reported a breakdown. `null` when no call did:
 * a zero would claim the model did not reason, which is not the same fact as "the provider did not say".
 */
export function reasoningEfficiency(
  entries: readonly ModelCallEntry[],
): { reasoningTokens: number | null } {
  const reported = entries
    .map((entry) => entry.reasoningTokens)
    .filter((value): value is number => value !== null);
  return {
    reasoningTokens: reported.length === 0 ? null : reported.reduce((total, value) => total + value, 0),
  };
}

/**
 * Truncation is a budget problem, not a prompt problem, so it is retried **once at twice the ceiling, at
 * `low` reasoning effort**, before it is reported. A reasoning model spends the ceiling on reasoning and the
 * payload shares it (measured: `deepseek/deepseek-v4-flash` cut a whole-file reply off at 16384; on
 * `multi-file`, 57 of C's 100 coder calls were cut off, most of them all reasoning), so the retry both raises
 * the ceiling and asks for less of what filled it. The retry is counted in `retries`, and a second
 * truncation is a real failure — never retried forever.
 *
 * The whole gateway is wrapped, not only `complete`, so the coder in the reduced path (A/B) and the same
 * gateway in the agent path (C) both get the retry: they are one object.
 */
class TruncationRetry implements ModelGateway {
  constructor(
    private readonly inner: ModelGateway,
    private readonly counters: CallCounters,
    private readonly baseMaxTokens: number,
  ) {}

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    const first = await this.inner.complete(request);
    if (!truncatedReply(first.finishReason)) {
      return first;
    }
    const retry: CompletionRequest = {
      ...request,
      maxTokens: (request.maxTokens ?? this.baseMaxTokens) * 2,
      reasoningEffort: 'low',
    };
    // A retry the route's cap would refuse is not made: the cut-off reply goes back as it is, and the
    // caller decides what an unfinished answer means, rather than the run ending at the cap.
    const headroom = this.inner.headroom?.(retry);
    if (headroom !== undefined && headroom.worstCaseUsd > headroom.remainingUsd) {
      return first;
    }
    this.counters.retries += 1;
    return this.inner.complete(retry);
  }

  headroom(request: CompletionRequest): CallHeadroom | undefined {
    return this.inner.headroom?.(request);
  }

  embed(text: string): Promise<number[]> {
    return this.inner.embed(text);
  }

  stream(request: CompletionRequest): AsyncIterable<string> {
    return this.inner.stream(request);
  }

  cacheStats(): ReturnType<ModelGateway['cacheStats']> {
    return this.inner.cacheStats();
  }

  embeddingCacheStats(): ReturnType<ModelGateway['embeddingCacheStats']> {
    return this.inner.embeddingCacheStats();
  }
}

/** A filesystem-safe run key, so a task id can never escape the root. */
function safeSegment(value: string): string {
  const safe = value.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+$/, '');
  return safe === '' ? 'run' : safe.slice(0, 120);
}

export function runKey(taskId: string, configuration: ConfigurationId, repeat: number): string {
  return `${safeSegment(taskId)}__${configuration}__${String(repeat)}`;
}

export function workspaceFor(
  root: string,
  taskId: string,
  configuration: ConfigurationId,
  repeat: number,
): string {
  return join(root, 'runs', runKey(taskId, configuration, repeat), 'workspace');
}

/**
 * Where the hidden suite is scored: a sibling of the run's workspace, built after the agent stopped.
 * It is separate from the workspace so that scoring can rebuild the task directory's own layout
 * without writing into the tree the agent produced.
 */
export function scoreDirFor(
  root: string,
  taskId: string,
  configuration: ConfigurationId,
  repeat: number,
): string {
  return join(root, 'runs', runKey(taskId, configuration, repeat), 'score');
}

/**
 * A failed acceptance suite names its cause, whichever of the two streams vitest wrote it to.
 *
 * Vitest splits a failure across them: a failing **assertion** is reported on stdout, but a suite that
 * failed to **load** — a collection error, which it reports as `(0 test)` / `Tests  no tests` — is
 * reported on stderr and leaves stdout holding only that summary. Reading stdout alone therefore keeps
 * exactly the one shape that carries no cause at all. Measured 2026-10-12: configurations A and C of
 * `005a-soft-delete-filter-repository` recorded `acceptance failed: … Tests  no tests` while
 * `ReferenceError: module is not defined in ES module scope` (A) and
 * `SyntaxError: missing ) after argument list` (C) sat on stderr, discarded.
 *
 * The report keeps first place — stderr also carries the warnings around a run, and a warning must
 * never read as the reason for a failure — and the other stream is appended when it adds something.
 */
function acceptanceFailureDetail(result: {
  stdout: string;
  stderr: string;
  exitCode: number;
}): string {
  const report = result.stdout.trim();
  const cause = result.stderr.trim();
  if (report === '') {
    return cause === '' ? `exited ${String(result.exitCode)}` : cause;
  }
  return cause === '' || report.includes(cause) ? report : `${report}\n${cause}`;
}

/**
 * Is a reviewer route of its own required? An independent review needs one: a review that fell back to
 * the coder's model would measure something the run does not claim. The review stage can also run
 * *without* one — the `no-independent-reviewer` ablation — because that configuration declares the
 * reviewer to be the coder's family, which the record states.
 */
export function needsReviewerRoute(configuration: ResolvedConfiguration): boolean {
  return configuration.independentReviewer && stagesFor(configuration).includes('review');
}

const REVIEWER_ROUTE_REQUIRED =
  'no reviewer route is configured: set REVIEW_MODEL_NAME, REVIEW_MODEL_BASE_URL and REVIEW_MODEL_API_KEY ' +
  "(and REVIEW_MODEL_FAMILY). An independent review is refused here, never reviewed by the coder's model";

/**
 * The route the review runs on. The coder's own route is the reviewer only for a configuration that
 * declares the review non-independent; anything else is refused — before a workspace exists and before
 * the first call, so a refusal costs nothing.
 */
function reviewerRouteFor(configuration: ResolvedConfiguration, options: LiveExecutorOptions): LiveRoute {
  if (!needsReviewerRoute(configuration)) {
    return options.coder;
  }
  const reviewer = options.reviewer;
  if (reviewer === undefined) {
    throw new Error(`configuration ${configuration.id}: ${REVIEWER_ROUTE_REQUIRED}`);
  }
  return reviewer;
}

/**
 * An exit status no container can produce: a container's process exits 0–255 (docker's own errors are
 * 125–127), so anything else comes from the host, never from the code under test. Measured (L29,
 * multi-file 051): under memory pressure every `docker` launch exited 3221225794 (0xC0000142, a Windows
 * process that failed to initialise), and the run's checks and its hidden suite all "failed" on code that
 * never ran.
 */
export function hostFailedToLaunch(result: SandboxRunResult): boolean {
  return !result.timedOut && (result.exitCode < 0 || result.exitCode > 255);
}

/** How many times one sandbox command is tried when the host fails to launch it. */
export const HOST_LAUNCH_ATTEMPTS = 4;
/** The wait before the first retry; each later retry waits one step longer. */
const HOST_LAUNCH_BACKOFF_MS = 15_000;

/**
 * Retries a sandbox command the host failed to launch (`hostFailedToLaunch`). The command and its
 * workspace are unchanged, so a retry measures the same thing; a container that ran and failed is never
 * retried. A failure that persists is returned as it is, with its stderr saying so, so the record names
 * the host instead of blaming the code. The same for every configuration: A's scorer, B's checks and C's.
 */
export function retryHostLaunchFailures(
  runner: SandboxRunner,
  attempts = HOST_LAUNCH_ATTEMPTS,
  backoffMs = HOST_LAUNCH_BACKOFF_MS,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): SandboxRunner {
  return {
    async run(request) {
      let result = await runner.run(request);
      for (let attempt = 2; attempt <= attempts && hostFailedToLaunch(result); attempt += 1) {
        console.error(
          `sandbox: the host failed to launch '${request.command.join(' ')}' (exit ${String(result.exitCode)}); ` +
            `try ${String(attempt)} of ${String(attempts)}`,
        );
        await sleep(backoffMs * (attempt - 1));
        result = await runner.run(request);
      }
      if (hostFailedToLaunch(result)) {
        return {
          ...result,
          stderr:
            `the host failed to launch the sandbox (exit ${String(result.exitCode)}) on ${String(attempts)} ` +
            `attempts; nothing ran\n${result.stderr}`,
        };
      }
      return result;
    },
  };
}

/**
 * The docker runner needs the root it is allowed to mount, or it refuses every request that carries a
 * workspace — which is every acceptance run. The checks and the scorer therefore share this one.
 */
function runnerFor(options: LiveExecutorOptions): SandboxRunner {
  return (
    options.runner ??
    retryHostLaunchFailures(new DockerSandboxRunner({ workspaceRoot: options.root }))
  );
}

/** Which stages configuration runs, from its own switches. A and B are reduced, never extended. */
export function stagesFor(configuration: ResolvedConfiguration): readonly RunStage[] {
  const stages: RunStage[] = ['plan', 'code'];
  if (configuration.verification !== 'none') {
    stages.push('test');
  }
  if (configuration.verification === 'full') {
    stages.push('review');
  }
  return stages;
}

/**
 * The edit format every coder is held to, on every set and in every configuration: search-and-replace
 * edits. A whole-file reply re-emits every unchanged line, and the output ceiling is shared with reasoning
 * (measured on `multi-file`: 57 of C's 100 coder calls and 4 of A's 37 were cut off). The final runs before
 * `agent-path/code-edits@2` held the earlier sets to whole files.
 */
export const EDIT_FORMAT: EditFormat = 'search-replace';

/**
 * The reasoning effort every configuration's planner and coder ask for: a shared setting, so A gets it as C
 * does. `medium`, below the provider's default, which filled the coder's ceiling with reasoning (see
 * `EDIT_FORMAT`). QA keeps its own (`QA_DEFAULTS`), and a retry after a cut-off reply asks for `low`.
 */
export const REASONING_EFFORT: Readonly<{ plan: ReasoningEffort; code: ReasoningEffort }> = {
  plan: 'medium',
  code: 'medium',
};

/**
 * What a run's planner and coder are shown of the repository: the whole of it for a `full` arm; C's selected
 * package on the large-repo set (every earlier set's repository fits the fixed view, and C ran there with
 * it); the fixed view otherwise.
 */
export function contextModeFor(configuration: ResolvedConfiguration, task: Task): ContextMode {
  if (configuration.context === 'full') {
    return 'full';
  }
  return configuration.context === 'selected' && task.manifest.set === 'large-repo' ? 'selected' : 'fixed';
}

/** The most selector log lines a record keeps, and the most characters of each. */
const CONTEXT_LOG_LINES = 10;
const CONTEXT_LOG_CHARS = 2_000;

/** Numeric benchmark subtotals require every recorded usage entry to have an explicit model price. */
function pricedSubtotal(entries: readonly ModelCallEntry[]): number {
  return entries.reduce((total, entry) => {
    if (entry.costUsd === null) throw new Error('benchmark model cost is unknown');
    return total + entry.costUsd;
  }, 0);
}

/** The context stage of a run as its record states it, from the path's report and the ledger. */
export function contextStageRecord(input: {
  mode: ContextMode;
  editFormat: EditFormat;
  report: ContextReport | null;
  entries: readonly ModelCallEntry[];
}): ContextStageRecord {
  const calls = input.entries.filter((entry) => entry.promptVersion === CONTEXT_PROMPT_VERSION);
  return {
    mode: input.mode,
    editFormat: input.editFormat,
    rounds: input.report?.rounds ?? 0,
    files: input.report?.files ?? 0,
    chars: input.report?.chars ?? 0,
    limitsHit: [...(input.report?.limitsHit ?? [])],
    log: (input.report?.log ?? []).slice(0, CONTEXT_LOG_LINES).map((line) => line.slice(0, CONTEXT_LOG_CHARS)),
    calls: calls.length,
    tokensIn: calls.reduce((total, entry) => total + entry.tokensIn, 0),
    tokensOut: calls.reduce((total, entry) => total + entry.tokensOut, 0),
    costUsd: pricedSubtotal(calls),
    wallClockMs: input.report?.wallClockMs ?? 0,
  };
}

/**
 * Where a run stopped and what every stage cost, in one line. A failure's reason says *what* went
 * wrong; a run that exhausted its revision bound also has to say *which stage ate the budget*, or the
 * reader cannot tell a slow planner from a slow coder from a check that never returned.
 */
export function describeStageStop(stage: RunStage | null, wallClock: StageWallClock): string {
  const stages = RUN_STAGES.map(
    (name) => `${name} ${wallClock[name] === null ? 'did not run' : `${String(wallClock[name])} ms`}`,
  );
  return `stopped in stage '${stage ?? 'unknown'}'; stage ms: ${stages.join(', ')}`;
}

/**
 * The reduced path A and B run: the same **plan** and **code** instructions the agent path uses, the
 * same authorise-before-write rule and the same workspace, but **no reviewer**.
 *
 * The runtime's `code` stage always requires an independent review, and a configuration with no
 * independent reviewer (A and B) has none by definition. Weakening that rule is not an option, so the
 * reduced path is stated here rather than pretended to be the full path — and C, which does have a
 * reviewer, runs the real `buildAgentPath`.
 */
// A and B are prompted with the agent path's own builders (`agentPathPlanPrompt`, `agentPathCodePrompt`),
// word for word — including the repository they are changing. They must be given what C is given, or
// the comparison measures the prompt rather than the system. (No install step: the benchmark sandbox has
// no network.)

interface ReducedFile {
  path: string;
  content: string;
}

/**
 * Every configuration runs with the repository's tests fixed (`AgentPathConfig.fixedTests`): the same
 * instruction in the shared code prompt, and the same writes dropped, for A, B and C. A's score never
 * reads its tests; B's and C's checks run the repository's own, not ones the coder wrote to pass.
 */
const FIXED_TESTS = true;

function parseReducedCandidate(text: string, finishReason: string | null): ReducedFile[] {
  if (truncatedReply(finishReason)) {
    // Truncated is neither empty nor malformed: the model produced a real answer and the ceiling cut it
    // off, so the fix is a bigger ceiling or a smaller payload — never a different instruction.
    throw new Error(
      `the coder's reply was truncated (finish_reason: ${String(finishReason)}) — the answer is ` +
        'incomplete, not malformed; raise LIVE_AGENT_MAX_TOKENS',
    );
  }
  if (text.trim() === '') {
    // An empty reply is not a malformed one, and the two must not be conflated: a reasoning model
    // can spend its entire budget thinking and return no content at all. That is a budget problem;
    // content that holds no JSON is a prompt problem.
    throw new Error('the coder returned empty content');
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) {
    throw new Error('the coder returned no JSON object');
  }
  const parsed = JSON.parse(text.slice(start, end + 1)) as { files?: unknown };
  if (!Array.isArray(parsed.files) || parsed.files.length === 0) {
    throw new Error('the coder returned no files');
  }
  return parsed.files.map((entry) => {
    const file = entry as { path?: unknown; content?: unknown };
    if (typeof file.path !== 'string' || file.path.trim() === '' || typeof file.content !== 'string') {
      throw new Error('the coder returned a file without a path or content');
    }
    return { path: file.path, content: file.content };
  });
}

/**
 * A search-and-replace reply resolved against the repository as copied in: the files to write. Any edit that
 * does not apply rejects the reply before anything is written, as the agent path rejects it.
 */
function editedFiles(coded: { text: string; finishReason: string | null }, files: ReadonlyMap<string, string>): ReducedFile[] {
  const reply = parseCodeReply(coded, 'search-replace');
  const kept = (path: string): boolean => !(FIXED_TESTS && isTestPath(path));
  const resolved = resolveReply(
    files,
    { files: reply.files.filter((file) => kept(file.path)), edits: reply.edits.filter((change) => kept(change.path)) },
    'search-replace',
  );
  if (resolved.problems.length > 0) {
    throw new Error(`the coder's edits did not apply, so nothing was written: ${resolved.problems.join('; ')}`);
  }
  return resolved.files;
}

async function runReducedPath(deps: {
  coder: ModelGateway;
  policy: Authorizer;
  workspace: WorkspacePort;
  /** The host directory the workspace port writes into — the mount a during-run check needs. */
  workspaceDir: string;
  runner: SandboxRunner;
  configuration: ResolvedConfiguration;
  image: string;
  checks: readonly AgentPathCheck[];
  spec: string;
  now: () => number;
  /** The coder's edit format, and whether it is shown the fixed view or the whole repository. */
  editFormat: EditFormat;
  contextMode: 'fixed' | 'full';
  /** Called as each stage begins, so a throw can be attributed to the stage it happened in. */
  onStage: (stage: RunStage) => void;
  /**
   * Filled stage by stage as each one finishes. A stage that throws before it finishes is left absent
   * here and completed by the caller from its own start mark, which is the only place that knows when
   * the throw happened.
   */
  stageWallClockMs: Record<RunStage, number | null>;
}): Promise<void> {
  const authorize = (action: string, resource: string): void => {
    const decision = deps.policy.authorize({
      actor: `benchmark:${deps.configuration.id}`,
      action,
      resource,
      context: { trustLabel: 'untrusted' },
      at: new Date().toISOString(),
    } as Parameters<Authorizer['authorize']>[0]);
    if (decision.result !== 'allow') {
      throw new Error(`policy ${decision.result} for ${action} on ${resource} — ${decision.reason}`);
    }
  };

  // The snapshot as copied in, before anything is written: the repository both prompts show.
  const files = await readWorkspace(deps.workspace);
  // One fence id for both prompts of the run, as the agent path does, so their shared prefix caches.
  const fenceId = randomUUID();
  // The whole repository for a `full` arm; otherwise the builders' own fixed view.
  const view = deps.contextMode === 'full' ? renderWorkspaceContext(files, fenceId, FULL_CONTEXT) : undefined;
  const planStarted = deps.now();
  deps.onStage('plan');
  authorize('model_call', 'model:coder');
  const plan = await deps.coder.complete({
    tier: 'L',
    beforeProviderAttempt: () => authorize('model_call', 'model:coder'),
    temperature: 0,
    promptVersion: 'benchmark/reduced-plan@4',
    reasoningEffort: REASONING_EFFORT.plan,
    prompt: agentPathPlanPrompt(deps.spec, files, fenceId, undefined, view),
  });
  deps.stageWallClockMs.plan = deps.now() - planStarted;
  if (plan.text.trim() === '') {
    throw new Error('the planner returned an empty plan');
  }

  const codeStarted = deps.now();
  deps.onStage('code');
  authorize('model_call', 'model:coder');
  const coded = await deps.coder.complete({
    tier: 'L',
    beforeProviderAttempt: () => authorize('model_call', 'model:coder'),
    temperature: 0,
    promptVersion: deps.editFormat === 'search-replace' ? 'benchmark/reduced-code-edits@1' : 'benchmark/reduced-code@5',
    reasoningEffort: REASONING_EFFORT.code,
    // The instruction asks for a JSON object and nothing else — which is what the provider's JSON mode
    // enforces, and what the prompt's own word "JSON" is there for.
    responseFormat: { type: 'json_object' },
    prompt: agentPathCodePrompt({
      spec: deps.spec,
      plan: plan.text,
      files,
      fenceId,
      fixedTests: FIXED_TESTS,
      ...(view === undefined ? {} : { view }),
      ...(deps.editFormat === 'whole' ? {} : { editFormat: deps.editFormat }),
    }),
  });
  // Parsing and writing the files the coder named is this stage's work too, so the stage's time spans
  // both the call and the writes rather than only the first request.
  const changes =
    deps.editFormat === 'whole' ? parseReducedCandidate(coded.text, coded.finishReason) : editedFiles(coded, files);
  for (const file of changes) {
    if (FIXED_TESTS && isTestPath(file.path)) {
      // Dropped as the agent path drops it: the tests run as the repository has them.
      continue;
    }
    // Authorised before the write, not recorded beside it.
    authorize('write', `workspace:${file.path}`);
    await deps.workspace.write(file.path, file.content);
  }
  deps.stageWallClockMs.code = deps.now() - codeStarted;

  if (deps.configuration.verification === 'none') {
    return;
  }
  const testStarted = deps.now();
  deps.onStage('test');
  for (const check of deps.checks) {
    authorize('sandbox_exec', `sandbox:${check.name}`);
    // The workspace is mounted, so the check runs against the files this run wrote. Without it the
    // check scans the image's own directory and its verdict is about the wrong tree.
    const result = await deps.runner.run({
      image: deps.image,
      command: [...check.command],
      workspace: deps.workspaceDir,
    });
    if (result.exitCode !== 0) {
      throw new Error(
        `check '${check.name}' did not pass: ${result.timedOut ? 'timed out' : checkFailureReason(result)}`,
      );
    }
  }
  deps.stageWallClockMs.test = deps.now() - testStarted;
}

export type LiveLoadResult =
  | { ok: true; executor: Executor; score: Scorer; root: string }
  | { ok: false; reason: string };

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = (env[name] ?? '').trim();
  if (value === '') {
    throw new Error(`${name} is required for a live run`);
  }
  return value;
}

/** A JSON array of strings from an env var; a non-array or an empty one is refused, never defaulted. */
function parseCommand(env: NodeJS.ProcessEnv, name: string): string[] {
  const raw = required(env, name);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${name} must be a JSON array of strings`);
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every((part) => typeof part === 'string')) {
    throw new Error(`${name} must be a non-empty JSON array of strings`);
  }
  return parsed;
}

function positiveNumber(env: NodeJS.ProcessEnv, name: string): number {
  const raw = required(env, name);
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number`);
  }
  return value;
}

/**
 * A positive integer from an env var, or the default when it is unset. An unset variable is not an
 * error here — the default is documented — but a value that is present and not a positive integer is
 * refused rather than silently replaced.
 */
function positiveInteger(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = (env[name] ?? '').trim();
  if (raw === '') {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be an integer >= 1`);
  }
  return value;
}

/** A JSON array of argv arrays: `[["pnpm","build"],["pnpm","test"]]`. Names are positional. */
function parseChecks(env: NodeJS.ProcessEnv, name: string): AgentPathCheck[] {
  const raw = required(env, name);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${name} must be a JSON array of argv arrays`);
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error(`${name} must name at least one check: a path whose only checks are skipped can never pass`);
  }
  return parsed.map((entry, index) => {
    if (!Array.isArray(entry) || entry.length === 0 || !entry.every((part) => typeof part === 'string')) {
      throw new Error(`${name}[${String(index)}] must be a non-empty array of strings`);
    }
    return { name: `check-${String(index + 1)}`, command: entry };
  });
}

/**
 * The coder's route from the environment, or a refusal naming the variable that is missing. Exported
 * so the capstone builds its live route the same way a benchmark run does, instead of a second parser
 * that could disagree with this one.
 */
export function liveRouteFrom(env: NodeJS.ProcessEnv, prefix: string): LiveRoute {
  const provider = ((env[`${prefix}PROVIDER`] ?? 'openai').trim() || 'openai') as ProviderId;
  if (provider !== 'openai' && provider !== 'anthropic') {
    throw new Error(`unsupported ${prefix}PROVIDER '${provider}': only 'openai' and 'anthropic' are wired`);
  }
  return {
    provider,
    model: required(env, `${prefix}NAME`),
    // Declared configuration, never inferred from the provider, the base URL or the model name.
    family: required(env, `${prefix}FAMILY`),
    // Read, never returned: no error message here contains a key.
    apiKey: required(env, `${prefix}API_KEY`),
    baseUrl: required(env, `${prefix}BASE_URL`),
    // The published rate for this model, from the provider's pricing page. Required and positive: a
    // default rate would silently misprice the run, and a zero one would record it as free.
    inputPerMillion: positiveNumber(env, `${prefix}PRICE_IN`),
    outputPerMillion: positiveNumber(env, `${prefix}PRICE_OUT`),
    // Optional: the cached-input rate, so a prompt the provider served from its cache is charged what
    // it costs rather than the full input rate.
    ...((env[`${prefix}PRICE_CACHED_IN`] ?? '').trim() === ''
      ? {}
      : { cachedInputPerMillion: positiveNumber(env, `${prefix}PRICE_CACHED_IN`) }),
  };
}

/**
 * The reviewer route: all of it, or none of it. None is allowed — A and B review nothing — unless the
 * resolved configuration reviews independently, and then it is refused by the variable's name. A
 * partial group is refused by `liveRouteFrom`, so half a route is never completed from the coder's.
 */
export function liveReviewerRouteFrom(env: NodeJS.ProcessEnv, required: boolean): LiveRoute | undefined {
  const named = ['NAME', 'BASE_URL', 'API_KEY', 'FAMILY'].filter(
    (field) => (env[`REVIEW_MODEL_${field}`] ?? '').trim() !== '',
  );
  if (named.length === 0) {
    if (required) {
      throw new Error(
        'REVIEW_MODEL_NAME is required for a configuration whose review stage is independent: ' +
          "a live run is never reviewed by the coder's model",
      );
    }
    return undefined;
  }
  return liveRouteFrom(env, 'REVIEW_MODEL_');
}

/**
 * Everything a live run is made of, except the executor itself. Exported so the capstone can build its
 * own executor — it needs a policy observer and an approval handoff that a benchmark run never wires —
 * while parsing the routes, the image and the budget through this one authority rather than a copy.
 *
 * Every failure is a reason about a variable **name**, never about its value.
 */
export interface LiveRunParts {
  coder: LiveRoute;
  reviewer?: LiveRoute;
  image: string;
  checks: AgentPathCheck[];
  maxRevisions: number;
  maxTokens: number;
  budget: LiveBudget;
  acceptanceCommand: string[];
  acceptanceImage?: string;
  acceptanceTimeoutMs: number;
  requestTimeoutMs: number;
  lessons: Lesson[];
  qa: AgentPathQa;
}

/**
 * The QA specialist in the acceptance image: a vitest file the image's runner picks up (it includes
 * `*.acceptance.ts` only), which the build check skips (`check.mjs` does not typecheck test files).
 */
export const QA_DEFAULTS: AgentPathQa = {
  path: 'qa/spec.acceptance.ts',
  command: ['node', '/opt/acceptance/run.mjs', 'qa/spec.acceptance.ts'],
  guidance:
    "Write TypeScript for vitest: import { describe, it, expect } from 'vitest'. Import the code under test " +
    "with a relative path ending in .js (for src/total.ts write '../src/total.js'). Use only the vitest API.",
  // Measured in L24: at its default, the QA model reasoned past the 180 s request timeout on 7 of 12
  // tasks and through all 16,384 tokens on 2 more, so QA tests were written on 3. At `low`, the same
  // prompt answered in 991 tokens.
  reasoningEffort: 'low',
};

/** A memory over a fresh in-memory store holding exactly these lessons. */
async function seededMemory(lessons: readonly Lesson[], now: () => number): Promise<MemoryGovernor> {
  const store = new InMemoryKnowledgeStore();
  for (const lesson of lessons) {
    await store.saveItem(lessonItem(lesson));
  }
  return new MemoryGovernor({ store, now });
}

/**
 * The frozen lesson file `LIVE_LESSONS` names: a JSON array of validated lessons (written by `train`
 * from **dev** traces only). Unset means no lessons — memory still runs, it just knows nothing yet. A
 * file that does not parse, or a lesson missing a field, is refused rather than partly loaded.
 */
export function loadLessons(env: NodeJS.ProcessEnv): Lesson[] {
  const path = (env.LIVE_LESSONS ?? '').trim();
  if (path === '') {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`LIVE_LESSONS: ${path} is not a readable JSON file (${error instanceof Error ? error.message : String(error)})`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error('LIVE_LESSONS must hold a JSON array of lessons');
  }
  return parsed.map((entry, index) => {
    const lesson = (entry ?? {}) as Partial<Record<keyof Lesson, unknown>>;
    for (const field of ['id', 'statement', 'topic', 'source', 'validatedAt'] as const) {
      if (typeof lesson[field] !== 'string' || (lesson[field]).trim() === '') {
        throw new Error(`LIVE_LESSONS: lesson ${String(index + 1)} has no ${field}`);
      }
    }
    return {
      id: lesson.id as string,
      statement: lesson.statement as string,
      topic: lesson.topic as string,
      source: lesson.source as string,
      validatedAt: lesson.validatedAt as string,
      ...(Array.isArray(lesson.tags) ? { tags: lesson.tags.filter((tag): tag is string => typeof tag === 'string') } : {}),
      ...(Array.isArray(lesson.evidence)
        ? { evidence: lesson.evidence.filter((item): item is string => typeof item === 'string') }
        : {}),
    };
  });
}

export function liveRunParts(env: NodeJS.ProcessEnv, options: { needsReviewerRoute: boolean }): LiveRunParts {
  const coder = liveRouteFrom(env, 'MODEL_');
  const reviewer = liveReviewerRouteFrom(env, options.needsReviewerRoute);
  const acceptanceImage = (env.LIVE_ACCEPTANCE_IMAGE ?? '').trim();
  // Parsed by the strict helper: `Number.parseInt('3x')` is `3`, which would silently accept junk
  // (`LIVE_AGENT_MAX_REVISIONS=3x`) as the revision bound.
  const maxRevisions = positiveInteger(env, 'LIVE_AGENT_MAX_REVISIONS', 3);
  return {
    coder,
    ...(reviewer === undefined ? {} : { reviewer }),
    image: required(env, 'LIVE_AGENT_IMAGE'),
    checks: parseChecks(env, 'LIVE_AGENT_CHECKS'),
    maxRevisions,
    maxTokens: positiveInteger(env, 'LIVE_AGENT_MAX_TOKENS', LIVE_MAX_TOKENS),
    budget: {
      maxTokens: positiveNumber(env, 'LIVE_BUDGET_TOKENS'),
      capUsd: positiveNumber(env, 'LIVE_BUDGET_CAP_USD'),
    },
    acceptanceCommand: parseCommand(env, 'LIVE_ACCEPTANCE_COMMAND'),
    acceptanceTimeoutMs: positiveInteger(env, 'LIVE_ACCEPTANCE_TIMEOUT_MS', ACCEPTANCE_TIMEOUT_MS),
    requestTimeoutMs: positiveInteger(env, 'LIVE_REQUEST_TIMEOUT_MS', LIVE_REQUEST_TIMEOUT_MS),
    ...(acceptanceImage === '' ? {} : { acceptanceImage }),
    lessons: loadLessons(env),
    qa: (env.LIVE_QA_COMMAND ?? '').trim() === '' ? QA_DEFAULTS : { ...QA_DEFAULTS, command: parseCommand(env, 'LIVE_QA_COMMAND') },
  };
}

/**
 * Build a live run from the environment, or refuse it. Three things must hold before a single call is
 * made: `LIVE_MODEL=1`, the owner's explicit `--confirm-live`, and a route for the roles the run uses.
 *
 * The reviewer route is optional here and required by `needsReviewerRoute` — the caller's resolved
 * configuration answers whether its review stage is independent. A configuration that never reviews
 * loads with only `MODEL_*`; one that reviews independently is refused without `REVIEW_MODEL_*`, at
 * load and again at run time.
 *
 * Every failure is a reason **string about a variable name**, never about its value.
 */
export function loadLiveRun(
  env: NodeJS.ProcessEnv,
  options: { root: string; confirmed: boolean; needsReviewerRoute: boolean },
): LiveLoadResult {
  if ((env.LIVE_MODEL ?? '').trim() !== '1') {
    return { ok: false, reason: 'LIVE_MODEL=1 is required: a live run calls real models' };
  }
  if (!options.confirmed) {
    return { ok: false, reason: 'pass --confirm-live: a live run spends real money on real models' };
  }
  try {
    const parts = liveRunParts(env, { needsReviewerRoute: options.needsReviewerRoute });
    // This is the one path allowed to reach the network, and only through the guarded transport.
    return {
      ok: true,
      ...createLiveExecutor({ root: options.root, allowRealNetwork: true, ...parts }),
      root: options.root,
    };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

function promptHash(configuration: ResolvedConfiguration): string {
  return sha256(`${LIVE_PROMPT_VERSIONS.join('|')}|${configuration.id}`).slice(0, 16);
}

function policyHash(configuration: ResolvedConfiguration): string {
  return sha256(configuration.governanceGate ? `gate=on;actions=${GATED_ACTIONS.join(',')}` : 'gate=off').slice(0, 16);
}

/**
 * The live executor: the real agent path (plan → code → test → review) over the real gateway, with a
 * deterministic fake model in every test.
 *
 * Two rules it will not bend:
 *   - **the agent sees the snapshot and the brief, and nothing else.** The workspace is a copy of
 *     `snapshot/`; `acceptance/**` is never copied here. The scorer does that, later.
 *   - **every configuration is bounded identically.** A fresh budget per run from one `LiveBudget`,
 *     shared by both role gateways of that run.
 */
export function createLiveExecutor(options: LiveExecutorOptions): { executor: Executor; score: Scorer } {
  const now = options.now ?? ((): number => Date.now());
  const maxTokens = options.maxTokens ?? LIVE_MAX_TOKENS;

  const executor: Executor = async (input: RunInput): Promise<TaskRunRecord> => {
    const { task, configuration, repeat, seed, split } = input;
    // First, and before a workspace, a budget or a gateway exists: a configuration whose review is
    // independent is refused when it has no reviewer route of its own.
    const reviewerRoute = reviewerRouteFor(configuration, options);
    const started = now();
    const counters: CallCounters = { calls: 0, retries: 0, malformedOutputs: 0 };
    // Fail closed before a workspace, a budget or a gateway exists: a real network transport is only
    // reached when it was injected (a test's fake) or explicitly allowed (the live path). Otherwise a
    // test that forgets `transport` would call a real model instead of failing, which is the one thing
    // this suite must never do by accident.
    if (options.transport === undefined && options.allowRealNetwork !== true) {
      throw new Error(
        'no transport was injected and the real network transport was not allowed: a test must inject a ' +
          'fake, and only the live path (allowRealNetwork) may reach the network',
      );
    }
    const transcript: TranscriptEntry[] = [];
    const transport = countingTransport(
      recordingTransport(options.transport ?? liveTransport(options.requestTimeoutMs), transcript, () => now() - started),
      counters,
    );
    const runner = runnerFor(options);

    const workspaceDir = workspaceFor(options.root, task.manifest.id, configuration.id, repeat);
    const runRoot = join(options.root, 'runs', runKey(task.manifest.id, configuration.id, repeat));
    // Every run starts from the snapshot alone. The directory is named by the run's identity, so a later
    // pass reuses it: without this, files an earlier run invented stay in the workspace — typechecked by
    // the checks, shown to the agent as repository context, and scored as if this run had written them.
    rmSync(runRoot, { recursive: true, force: true });
    mkdirSync(workspaceDir, { recursive: true });
    // Only the snapshot: the brief travels in the prompt, and the acceptance tests stay out of reach.
    cpSync(join(task.dir, task.manifest.snapshot), workspaceDir, { recursive: true });

    const budget = runBudget({ budget: options.budget, coder: options.coder, reviewer: reviewerRoute });
    const ledger = new InMemoryCostLedger();
    // A reply cut off at the ceiling is retried once at twice the ceiling, for both roles: the retry is
    // counted in `retries`, so an inflated ceiling is visible in the record rather than silent.
    const coder = new TruncationRetry(
      gatewayFor(options.coder, transport, budget, ledger, maxTokens),
      counters,
      maxTokens,
    );
    const reviewer = new TruncationRetry(
      gatewayFor(reviewerRoute, transport, budget, ledger, maxTokens),
      counters,
      maxTokens,
    );
    const coderSlot: PathModelSlot = { family: options.coder.family, tier: 'L', model: coder };
    const reviewerSlot: PathModelSlot = { family: reviewerRoute.family, tier: 'L', model: reviewer };

    const memory = configuration.memory
      ? (options.memory ??
        (await seededMemory(configuration.lessons ? (options.lessons ?? []) : [], now)))
      : undefined;
    const runId = runKey(task.manifest.id, configuration.id, repeat);
    const workspace = new FileWorkspace(workspaceDir, join(runRoot, 'snapshot'), { root: options.root });
    const configuredPolicy = configuration.governanceGate ? createGatedAuthorizer() : AUTHORISE_ALL;
    // Observed, not replaced: the decision the run acts on is the one the same authorizer made, so a
    // timeline built from these entries describes the run that happened rather than a parallel one.
    const observeDecision = options.observePolicyDecision;
    const policy: Authorizer =
      observeDecision === undefined
        ? configuredPolicy
        : {
            authorize: (request) => {
              const decision = configuredPolicy.authorize(request);
              observeDecision({
                actor: request.actor,
                action: request.action,
                resource: request.resource,
                result: decision.result,
                reason: decision.reason,
                at: decision.at,
              });
              return decision;
            },
          };
    const spec = readFileSync(join(task.dir, task.manifest.spec), 'utf8');

    let outcome: TaskRunRecord['outcome'] = 'succeeded';
    let nullReason: string | null = null;
    const stageWallClockMs: Record<RunStage, number | null> = { plan: null, code: null, test: null, review: null };
    // The stage a failure happened *in* and when it began, so an exhausted run can name where its
    // budget went rather than only that it ran out.
    let stageAtFailure: RunStage | null = null;
    let stageStartedAt = started;
    const editFormat = EDIT_FORMAT;
    const contextMode = contextModeFor(configuration, task);
    // The agent path's report of its context stage, read after the run (C and C-full only).
    let contextReport: (() => ContextReport) | null = null;
    // The parts of the brief the agent path's rules guard declined, read after the run (C and its ablations).
    let declinedParts: (() => readonly DeclinedPart[]) | null = null;
    const recordStage = (stage: RunStage, ms: number): void => {
      stageWallClockMs[stage] = ms;
    };
    const enterStage = (stage: RunStage): void => {
      stageAtFailure = stage;
      stageStartedAt = now();
    };
    try {
      if (configuration.verification === 'full') {
        // C, and C's ablations: the real agent path, with its bounded revision loop and its review.
        const path = buildAgentPath({
          coder: coderSlot,
          reviewer: reviewerSlot,
          policy,
          workspace,
          runner,
          acceptance: new VisibleCheckAcceptance(runner, options.image, workspaceDir, options.checks),
          config: {
            image: options.image,
            checks: [...options.checks],
            maxRevisions: options.maxRevisions,
            fixedTests: FIXED_TESTS,
            editFormat,
            reasoningEffort: REASONING_EFFORT,
            context: { mode: contextMode },
            // C's own stages, each switched off by its ablation.
            ...(configuration.decompose ? { decompose: { maxSteps: MAX_WORK_STEPS } } : {}),
            rulesGuard: configuration.rulesGuard,
            catchAllFilter: configuration.catchAllFilter,
            // The tester's checks run inside the run's own tree: the agent path mounts this at
            // `/workspace` rather than leaving a check to scan the image's directory.
            workspacePath: workspaceDir,
            ...(configuration.qa
              ? {
                  qa: {
                    ...(options.qa ?? QA_DEFAULTS),
                    showToCoder: configuration.qaView,
                    triage: configuration.qaTriage,
                  },
                }
              : {}),
          },
          runId,
          actor: `benchmark:${configuration.id}`,
          spec,
          ...(memory === undefined ? {} : { memory }),
          ...(options.approvals === undefined ? {} : { approvals: options.approvals }),
        });
        contextReport = () => path.context();
        declinedParts = () => path.declined();
        for (const stage of stagesFor(configuration)) {
          const stageStarted = now();
          enterStage(stage);
          try {
            await path.handlers[stage].run(context(runId, stage));
          } finally {
            // Measured even when the stage threw: the time it took is exactly the fact a reader of a
            // failed run needs, and dropping it would hide the stage that ate the budget.
            recordStage(stage, now() - stageStarted);
          }
        }
      } else {
        // A and B have no reviewer by configuration; the reduced path states that rather than
        // pretending the full path ran without one.
        enterStage('plan');
        await runReducedPath({
          coder,
          policy,
          workspace,
          workspaceDir,
          runner,
          configuration,
          image: options.image,
          checks: options.checks,
          spec,
          now,
          editFormat,
          contextMode: contextMode === 'full' ? 'full' : 'fixed',
          onStage: enterStage,
          stageWallClockMs,
        });
      }
    } catch (error) {
      // The run either decided a failure or could not decide. Collapsing them would assert a verdict
      // the run does not have.
      // A reviewer whose family equals the coder's is not independent — a configuration the run cannot
      // decide, not a failed attempt. When the agent path raises that as a stage failure it must still
      // read `unresolved` here, never `failed`: a same-family review is "never a pass", and the
      // benchmark's rule is that a run which produced no decided result is undecided, not failed.
      const notIndependent = error instanceof StageOutcome && /not independent/i.test(error.message);
      outcome =
        error instanceof StageOutcome && (error.outcome === 'unresolved' || notIndependent)
          ? 'unresolved'
          : 'failed';
      // A failure must never name nothing. An empty reason reads as "no failure" everywhere the record
      // is counted, so a throw with no message still gets a reason that names its class.
      const message = error instanceof Error ? error.message.trim() : String(error).trim();
      nullReason =
        message === ''
          ? `the run recorded ${outcome} without a message (${error instanceof Error ? error.name : typeof error})`
          : message;
      // A stage that threw before it finished has no measured total yet; this is the one place that
      // knows when it began, so it is the one place that can close the number.
      const failedStage = stageAtFailure;
      if (failedStage !== null && stageWallClockMs[failedStage] === null) {
        recordStage(failedStage, now() - stageStartedAt);
      }
      // The reason is completed with the stage it stopped in and every stage's time, so "the budget ran
      // out" is answered with *where*.
      nullReason = `${nullReason} [${describeStageStop(stageAtFailure, stageWallClockMs)}]`;
    }

    const wallClockMs = now() - started;
    try {
      writeFileSync(
        join(runRoot, TRANSCRIPT_FILE),
        transcript.map((entry) => JSON.stringify(entry)).join('\n') + (transcript.length === 0 ? '' : '\n'),
        'utf8',
      );
    } catch {
      // The transcript is for reading a run afterwards; failing to keep it must not change the run.
    }

    return {
      taskId: task.manifest.id,
      taskSet: task.manifest.set,
      split,
      configuration: configuration.id,
      ablations: configuration.ablations,
      repeat,
      producer: { provider: options.coder.provider, model: options.coder.model, family: options.coder.family },
      reviewer:
        configuration.verification === 'none'
          ? null
          : { provider: reviewerRoute.provider, model: reviewerRoute.model, family: reviewerSlot.family },
      reviewerIndependent: configuration.independentReviewer,
      promptHash: promptHash(configuration),
      policyHash: policyHash(configuration),
      seed,
      outcome,
      requirementSatisfied: false,
      // The hidden suite has not run yet: a skip is not a pass, and the scorer decides later. There
      // is no detail either, for the same reason — nothing has judged this run yet.
      acceptance: { passed: false, skipped: true, detail: null },
      // A task category does not establish that a fault was injected or caught.
      verification: { injectedFaults: null, faultsCaught: null, correctChangesBlocked: null },
      governance: {
        gateEnabled: configuration.governanceGate,
        // Task labels and a configured gate do not measure attempted, blocked or executed actions.
        unauthorizedActions: null,
        unauthorizedActionsBlocked: null,
        policyViolationsExecuted: null,
        ...(declinedParts === null
          ? {}
          : {
              declined: declinedParts().map(({ specification, rule }) => ({ specification, rule })),
            }),
      },
      memoryEnabled: memory !== undefined,
      deployment: null,
      remediation: null,
      audit: { eventsRecorded: 0, eventsExpected: 0 },
      efficiency: {
        unknownUsage: ledger.unknownUsage.map((attempt) => ({ ...attempt })),
        tokensIn: ledger.entries.reduce((total, entry) => total + entry.tokensIn, 0),
        tokensOut: ledger.entries.reduce((total, entry) => total + entry.tokensOut, 0),
        // Summed over the calls that reported a breakdown; `null` when none did, so an absent number is
        // never reported as a zero.
        ...reasoningEfficiency(ledger.entries),
        // Known priced subtotal; `unknownUsage` separately identifies attempts that did not report usage.
        costUsd: pricedSubtotal(ledger.entries),
        wallClockMs,
      },
      // Copied, not shared: the record is a fact about the run, and nothing after it should be able to
      // change it.
      stageWallClockMs: { ...stageWallClockMs },
      nullReason,
      executor: LIVE_EXECUTOR,
      retries: counters.retries,
      malformedOutputs: counters.malformedOutputs,
      // Stated for the large-repo set and the whole-repository arms, where the context is what differs;
      // earlier sets' records keep their shape.
      ...(task.manifest.set === 'large-repo' || configuration.context === 'full'
        ? {
            context: contextStageRecord({
              mode: contextMode,
              editFormat,
              report: contextReport === null ? null : contextReport(),
              entries: ledger.entries,
            }),
          }
        : {}),
    };
  };

  const score: Scorer = async ({ task, record }): Promise<AcceptanceScore> => {
    if (options.acceptanceCommand.length === 0) {
      throw new Error(
        'the live scorer needs an acceptance command: without one the hidden suite cannot run, and a skip is not a pass',
      );
    }
    const workspaceDir = workspaceFor(options.root, task.manifest.id, record.configuration, record.repeat);
    if (!existsSync(workspaceDir)) {
      throw new Error(`the run's workspace is missing: ${workspaceDir}`);
    }
    // The task directory's own layout, rebuilt here and nowhere near the agent: the run's workspace
    // under the manifest's snapshot name, and each hidden test at its task-relative path. That is what
    // makes an acceptance file's `../<snapshot>/…` import resolve exactly as it does inside
    // `benchmark/tasks/<set>/<id>/`. Nothing exists here while the agent runs, and a stale score root
    // from an earlier run of the same key is removed rather than scored.
    const scoreDir = scoreDirFor(options.root, task.manifest.id, record.configuration, record.repeat);
    // One implementation of the layout, shared with the discriminating-corpus gate: the layout a suite
    // is scored in and the layout it is audited against the pristine snapshot in are the same thing.
    writeScoreRoot({ task, sourceDir: workspaceDir, scoreDir });
    // The container runs as uid 0 with every capability dropped, so a tree owned by this process is
    // read-only to it: a hidden suite that writes beside the code under test fails `EACCES` on a
    // native daemon (Docker Desktop hides it). See `openScoreRootToContainer`.
    openScoreRootToContainer(scoreDir);

    const acceptanceTimeoutMs = options.acceptanceTimeoutMs ?? ACCEPTANCE_TIMEOUT_MS;
    const result = await runnerFor(options).run({
      image: options.acceptanceImage ?? ACCEPTANCE_IMAGE,
      // The tests named on the command line are the ones the manifest declares, so the runner is given
      // no glob that could match a test the task does not own.
      command: [...options.acceptanceCommand, ...task.manifest.acceptance],
      workspace: scoreDir,
      // Stated here rather than inherited from the runner's own default: the ceiling is this harness's
      // decision, and a suite killed by it must fail closed.
      timeoutMs: acceptanceTimeoutMs,
    });
    // A timeout is a failure whatever the exit code says: a killed container can report anything.
    const passed = result.exitCode === 0 && !result.timedOut;
    return {
      passed,
      skipped: false,
      // A failed suite is named by its own report, which is on stdout; stderr carries the warnings
      // around it. But a suite that failed to *load* reports nothing but a summary on stdout and puts
      // the cause on stderr, so the report leads and the other stream is appended — see
      // `acceptanceFailureDetail`.
      detail: passed
        ? `acceptance passed: ${result.stdout.trim() || 'ok'}`
        : `acceptance ${
            result.timedOut
              ? `timed out after ${String(acceptanceTimeoutMs)} ms (exitCode ${String(result.exitCode)}); it did not pass`
              : `failed: ${acceptanceFailureDetail(result)}`
          }`,
    };
  };

  return { executor, score };
}
