import { randomUUID } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
} from '@buildasaas/model-gateway';
import { HttpSourceFetcher } from '@buildasaas/research';
import type { WebFetcher } from '@buildasaas/research';
import { DockerSandboxRunner } from '@buildasaas/sandbox';
import type { SandboxRunResult, SandboxRunner } from '@buildasaas/sandbox';
import {
  AGENT_PATH_PROMPT_VERSIONS,
  CONTEXT_POLICY_VERSION,
  FINAL_AUDIT_PROMPT_VERSION,
  FileWorkspace,
  StageOutcome,
  agentPathCodePrompt,
  agentPathPlanPrompt,
  buildAgentPath,
  checkFailureReason,
  isTestPath,
  outcomeRecord,
  parseLearnedTable,
  parseRouterRules,
  readWorkspace,
  runAdaptiveWithFinalAudit,
  runSingleAgentWithFinalAudit,
  runSingleAgentBaseline,
  truncatedReply,
} from '@buildasaas/runtime';
import type {
  AcceptancePort,
  AgentPathCheck,
  AgentPathQa,
  AgentPathDeps,
  Authorizer,
  CheckResult,
  LearnedTable,
  MeshAuditReport,
  PathModelSlot,
  PathReport,
  RouterRules,
  SingleAgentAuditReport,
  StageContext,
  WorkspacePort,
} from '@buildasaas/runtime';

import { corpusOfSet } from './corpus.js';
import { sha256 } from './hash.js';
import { ACCEPTANCE_IMAGE, PYTHON_ACCEPTANCE_IMAGE } from './images.js';
import { CONTRACT_VERSION, applyContractStrict } from './contracts.js';
import { pythonImageForTask } from './interpreters.js';
import { checksFor, taskLanguage } from './task-checks.js';
import { openScoreRootToContainer, writeScoreRoot } from './discriminating.js';
import type { Executor, RunInput } from './executors.js';
import { snapshotProfile } from './offline-route.js';
import { REASONING_EFFORTS, RUN_STAGES, TASK_SETS } from './types.js';
import type {
  ConfigurationId,
  ModelRoute,
  ReasoningEffort,
  PathSummary,
  ResolvedConfiguration,
  RunStage,
  SplitName,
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
] as const;

/**
 * The reduced path's prompt label for a runtime prompt version: `agent-path/plan@4` is
 * `benchmark/reduced-plan@4`. Derived, never typed: the labels were hand-copied strings, so a runtime
 * prompt change would have left A and B labelled with a version that no longer ran.
 */
export function reducedPromptVersion(version: string): string {
  return `benchmark/reduced-${version.slice(version.indexOf('/') + 1)}`;
}

export { ACCEPTANCE_IMAGE, PYTHON_ACCEPTANCE_IMAGE } from './images.js';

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
   * `computeCost` returns 0 for a model with no entry of its own, so an unpriced route would record
   * `costUsd: 0` — a number that reads as "free" rather than "unmeasured".
   */
  inputPerMillion: number;
  outputPerMillion: number;
  /** The provider's prompt-cache input rate (`<prefix>PRICE_CACHED_IN`), when it publishes one. */
  cachedInputPerMillion?: number;
  /**
   * Read this route's completions as a stream (`<prefix>STREAM=1`): the same answers, but the first bytes
   * arrive at once, so a provider edge that cuts off a silent request (HTTP 524) does not. Off unless set.
   */
  stream?: boolean;
  /**
   * The reasoning effort every request on this route is sent at unless it names its own
   * (`<prefix>REASONING_EFFORT`). Unlike streaming it changes the answer, so the run record names it.
   */
  reasoningEffort?: ReasoningEffort;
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

/**
 * Whether a fetched page contains a packet's quoted claim, tolerating what HTML does to a quotation and
 * rejecting what it does not. A served page is HTML: entities are encoded, whitespace is reflowed, and a
 * quotation may span a line break. The previous rule — `body.toLowerCase().includes(quote.toLowerCase())`
 * — required the packet's exact characters, so a correct source whose page served `&mdash;` for `—` or
 * collapsed a newline inside the sentence read as "the claim is not there". That is a matching defect,
 * not a missing claim, and it is why all 15 research tasks recorded zero verified sources on 2026-11-27.
 *
 * The comparison normalises whitespace and the handful of entities a quotation carries, and nothing else:
 * the claim's words must still appear contiguously, so a page that merely shares keywords is not evidence.
 */
export function quotePresent(body: string, quote: string): boolean {
  const normalise = (text: string): string =>
    text
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&mdash;/gi, '—')
      .replace(/&ndash;/gi, '–')
      .replace(/&[a-z]+;/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  const needle = normalise(quote);
  return needle !== '' && normalise(body).includes(needle);
}

/**
 * The canonical short form an exact-match research suite expects, from a model's answer.
 *
 * The 2026-11-27 run recorded two research failures that were **serialisation, not knowledge**: the model
 * answered correctly and with a citation — `"Yes. Password hashes are supposed to be salted…"` — and the
 * hidden suite compared that sentence with `"yes"`. The contract layer (`contracts.ts`) now tells the
 * model what form to write; this normalisation is what makes a still-prose reply acceptable rather than
 * a false negative, without ever inventing an answer.
 *
 * The rules, in order:
 *  - a leading yes/no word is the answer: `"Yes. …"` → `"yes"`, `"No, but …"` → `"no"`. This is the
 *    measured case, and it cannot turn a "no" into a "yes" because it reads the word the model wrote.
 *  - a reply that already looks canonical (a single token, a code, a header name) is returned trimmed of
 *    surrounding punctuation and quotes.
 *  - anything else is returned verbatim: a prose answer to a prose question is the model's answer, and
 *    shortening it would be this harness answering instead.
 */
export function canonicalResearchAnswer(answer: string): string {
  const trimmed = answer.trim();
  const unquoted = trimmed.replace(/^["'`]+|["'`]+$/g, '').trim();
  // A bare yes/no (any case) is already the token.
  if (/^(yes|no)$/i.test(unquoted)) {
    return unquoted.toLowerCase();
  }
  const yesNo = /^(yes|no)\b[.!:,\s—-]/i.exec(unquoted);
  if (yesNo !== null) {
    return (yesNo[1] ?? '').toLowerCase();
  }
  // A one-token answer (possibly with a trailing period) is already canonical: `404.` → `404`.
  if (/^\S+$/.test(unquoted)) {
    return unquoted.replace(/[.,;!]+$/g, '');
  }
  return trimmed;
}

/**
 * The live research port for one arm.
 * no-research arm never calls it, and both arms then run exactly the same downstream stages
 * (plan → code → test → review). It is a seam, not a stub: `createLiveResearchPort` performs the
 * search/fetch/verify/synthesise work; a test injects a counting fake.
 */
export interface LiveResearchDecision {
  action: string;
  resource: string;
  result: string;
  reason: string;
}

export interface LiveResearchArtifact {
  answer: string;
  citations: readonly string[];
}

export interface LiveResearchRequest {
  task: Task;
  runId: string;
  spec: string;
  workspaceDir: string;
  configuration: ResolvedConfiguration;
  now: () => number;
  /** Who acts, for the policy decision and the audit entry. */
  actor: string;
  /** The run's own authorizer: every fetch and the artifact write pass through it. */
  policy: Authorizer;
  /** The run's own coder route, so a research completion is charged to the run's ledger and caps. */
  complete: (prompt: string) => Promise<string>;
}

export interface LiveResearchResult {
  /** Pages actually fetched and whose quoted claim was found verbatim. */
  sources: number;
  /** Model calls made by the research step (0 for a task where research does not apply). */
  calls: number;
  detail: string;
  /** Every policy decision the research step made, in order (the audit trail). */
  decisions?: readonly LiveResearchDecision[];
  /** The verified answer the agent path consumes; absent when nothing was written. */
  artifact?: LiveResearchArtifact | null;
}

export type LiveResearch = (request: LiveResearchRequest) => Promise<LiveResearchResult>;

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
  /**
   * The image a Python hidden suite runs in. Defaults to {@link PYTHON_ACCEPTANCE_IMAGE}; it is a
   * separate image because the TypeScript acceptance image has no Python interpreter.
   */
  pythonAcceptanceImage?: string;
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
   * The live research step for an arm whose resolved configuration has `research: true`. The
   * no-research arm (`C-revised-without-research`) never calls it. Wired by `loadLiveRun` with
   * `createLiveResearchPort`; a test injects a fake to count calls. Absent, the full arm records
   * honestly that no research port was wired and `calls: 0` — it never pretends research ran.
   */
  research?: LiveResearch;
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
  /**
   * The rules an adaptive configuration (D) routes by (`LIVE_ROUTER_RULES`). Required by exactly those
   * configurations, and refused before any call when absent: rules are read, never defaulted.
   */
  router?: RouterRules;
  /** The table D's `learned-router` ablation routes by (`LIVE_LEARNED_ROUTER`), fitted on dev outcomes only. */
  learnedRouter?: LearnedTable;
  /**
   * Configuration G: how many complete D-plus-audit attempts are allowed
   * (`LIVE_FINAL_AUDIT_ATTEMPTS`). Defaults to 2. Each attempt and every audit call is charged to the
   * same run budget as D, so the gate buys no extra headroom.
   */
  auditAttempts?: number;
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
      // A streamed reply passes through; its chunks are the adapter's to read (and to refuse as malformed).
      ...(response.body === undefined || response.body === null ? {} : { body: response.body }),
    };
  };
}

/** Where a live run keeps its model exchanges, beside its workspace: one JSON object per line. */
export const TRANSCRIPT_FILE = 'transcript.jsonl';

/** E's durable audit history: one JSON object per mandatory audit, never rewritten. */
export const AUDIT_HISTORY_FILE = 'audit-history.jsonl';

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
    const body = response.body;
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
      // A streamed reply must reach the adapter: without its body, every streamed call was refused as
      // "streamed response has no body" (2026-10-20). It passes through as read, recorded as its raw text.
      ...(body === undefined || body === null ? {} : { body: recordedBody(body, entry) }),
    };
  };
}

/** A streamed body passed through chunk by chunk, its text kept on the transcript entry once it ends. */
async function* recordedBody(body: AsyncIterable<Uint8Array>, entry: TranscriptEntry): AsyncGenerator<Uint8Array> {
  const decoder = new TextDecoder();
  let text = '';
  try {
    for await (const chunk of body) {
      text += decoder.decode(chunk, { stream: true });
      yield chunk;
    }
  } finally {
    entry.reply = text + decoder.decode();
  }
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
 * No acceptance suite runs during the agent's own run. The runtime's acceptance port reports a
 * `skipped` case when it has none — which the tester treats as not-passed — so this returns **no
 * cases at all**: during the run the agent is judged by its configured checks, and the hidden suite is
 * applied by the scorer afterwards. Nothing here can read `acceptance/**`.
 */
export class NoAcceptance implements AcceptancePort {
  results(): Promise<readonly CheckResult[]> {
    return Promise.resolve([]);
  }
}

function adapterFor(route: LiveRoute, transport: Transport): OpenAiAdapter | AnthropicAdapter {
  return route.provider === 'anthropic'
    ? new AnthropicAdapter({ apiKey: route.apiKey, baseUrl: route.baseUrl, transport })
    : new OpenAiAdapter({ apiKey: route.apiKey, baseUrl: route.baseUrl, transport });
}

/**
 * One route's model as a plain completion port, budgeted like a run (`LiveBudget`), for the work around
 * a pass that is not a scored run — drafting a lesson from a failure. What it spends is returned on
 * every call, so the caller can put it on the pass ledger.
 */
export function routeModel(
  route: LiveRoute,
  budget: LiveBudget,
  maxTokens: number,
  transport: Transport = liveTransport(),
): { complete(prompt: string): Promise<{ text: string; costUsd: number }> } {
  const gateway = gatewayFor(
    route,
    transport,
    runBudget({ budget, coder: route, reviewer: route }),
    new InMemoryCostLedger(),
    maxTokens,
  );
  return {
    complete: async (prompt) => {
      const result = await gateway.complete({
        tier: 'L',
        prompt,
        temperature: 0,
        responseFormat: { type: 'json_object' },
      });
      return { text: result.text, costUsd: result.costUsd };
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
    routes: {
      L: [
        {
          provider: route.provider,
          model: route.model,
          ...(route.stream === true ? { stream: true } : {}),
          ...(route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort }),
        },
      ],
    },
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
export function createGatedAuthorizer(): Authorizer {
  // `web_fetch` is on the allowlist for the research step, and only there: the fetcher itself is the
  // guarded public one, and the research port still asks the gate for every URL before fetching it.
  const allowed = new Set(['read', 'write', 'sandbox_exec', 'web_fetch']);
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
 * Truncation is a budget problem, not a prompt problem, so it is retried **once at twice the ceiling**
 * before it is reported. A reasoning model spends the ceiling on reasoning and the payload shares it
 * (measured: `deepseek/deepseek-v4-flash` cut a whole-file reply off at 16384), and a retry that raises
 * the ceiling is the smallest fix. The retry is counted in `retries`, and a second truncation is a real
 * failure — never retried forever.
 *
 * The whole gateway is wrapped, not only `complete`, so the coder in the reduced path (A/B) and the same
 * gateway in the agent path (C) both get the retry: they are one object.
 */
export class TruncationRetry implements ModelGateway {
  constructor(
    private readonly inner: ModelGateway,
    private readonly counters: CallCounters,
    private readonly baseMaxTokens: number,
  ) {}

  async complete(request: CompletionRequest): Promise<CompletionResult> {
    let first: CompletionResult;
    try {
      first = await this.inner.complete(request);
    } catch (error) {
      // Some providers (measured: a free stealth model) reject `response_format` outright. The prompts
      // already ask for JSON, so retry once without it rather than losing the route entirely.
      const message = error instanceof Error ? error.message : String(error);
      if (request.responseFormat === undefined || !/structured output|response_format/iu.test(message)) {
        throw error;
      }
      this.counters.retries += 1;
      // `exactOptionalPropertyTypes` forbids `responseFormat: undefined`; omit the key instead.
      const { responseFormat: _omitted, ...plain } = request;
      return this.inner.complete(plain);
    }
    if (!truncatedReply(first.finishReason)) {
      return first;
    }
    this.counters.retries += 1;
    return this.inner.complete({ ...request, maxTokens: (request.maxTokens ?? this.baseMaxTokens) * 2 });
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

/** One sandbox run of a task's hidden acceptance material. */
export interface AcceptanceRun {
  image: string;
  command: readonly string[];
}

/**
 * The scorer dispatches by the acceptance files' own type. A `.py` suite runs in the pinned Python
 * image (`python /workspace/acceptance/…`), one run per declared file; a TypeScript suite runs in the
 * repository's acceptance image with the configured command. A task that somehow declares both gets
 * both, and every run must pass. The evaluator-only material is the same either way: the score root is
 * built from the run's workspace and the hidden files, never from the agent's workspace.
 */
export function acceptanceRunsFor(
  task: Task,
  options: Pick<LiveExecutorOptions, 'acceptanceCommand' | 'acceptanceImage' | 'pythonAcceptanceImage'>,
): AcceptanceRun[] {
  const python = task.manifest.acceptance.filter((entry) => entry.toLowerCase().endsWith('.py'));
  const other = task.manifest.acceptance.filter((entry) => !entry.toLowerCase().endsWith('.py'));
  const runs: AcceptanceRun[] = [];
  if (python.length > 0) {
    // The interpreter is the task's declared one, so a PEP 695 fixture is scored on 3.12 rather than
    // being called a model failure by an interpreter that cannot parse its own suite. An explicit
    // `pythonAcceptanceImage` still wins (an operator pinning a digest), but the default is per task.
    // The hidden source is read only to detect a declaration the registry lacks; a synthetic task (a
    // unit test's fixture with no `dir` or no known set) falls back to the default image rather than
    // being refused here. The real scorer always passes a loaded task, where the declaration is present.
    const hidden =
      typeof task.dir === 'string'
        ? python
            .filter((entry) => existsSync(join(task.dir, entry)))
            .map((entry) => readFileSync(join(task.dir, entry), 'utf8'))
            .join('\n')
        : '';
    const declared =
      (TASK_SETS as readonly string[]).includes(task.manifest.set)
        ? pythonImageForTask(task.manifest.id, task.manifest.set, hidden)
        : PYTHON_ACCEPTANCE_IMAGE;
    const image = options.pythonAcceptanceImage ?? declared;
    for (const relative of python) {
      runs.push({
        image,
        command: ['python', `/workspace/${relative.split(/[\\/]/).join('/')}`],
      });
    }
  }
  if (other.length > 0) {
    runs.push({
      image: options.acceptanceImage ?? ACCEPTANCE_IMAGE,
      command: [...options.acceptanceCommand, ...other],
    });
  }
  return runs;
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

/** E needs a separate auditor route: verification is independent of the single coding agent. */
export function needsAuditorRoute(configuration: ResolvedConfiguration): boolean {
  return configuration.finalAudit === true;
}

/** Independently capped routes one run uses: C's reviewer, or E's auditor, is a second route. */
export function routesPerRun(configuration: ResolvedConfiguration): number {
  return needsReviewerRoute(configuration) || needsAuditorRoute(configuration) ? 2 : 1;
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
  if (!needsReviewerRoute(configuration) && configuration.finalAudit !== true) {
    return options.coder;
  }
  const reviewer = options.reviewer;
  if (reviewer === undefined) {
    throw new Error(`configuration ${configuration.id}: ${REVIEWER_ROUTE_REQUIRED}`);
  }
  return reviewer;
}

/**
 * The router an adaptive configuration runs with, or `null` on the fixed path. Refused before a workspace
 * exists when it has none: rules are always read from a file, never defaulted, so every run names the rules
 * it routes by — `routers/router-1.json` for the held-out comparison, any rules file for a dev run — and the
 * record carries their version.
 */
function routerFor(
  configuration: ResolvedConfiguration,
  options: LiveExecutorOptions,
): { rules: RouterRules; learned?: LearnedTable } | null {
  if (configuration.orchestration !== 'adaptive') {
    return null;
  }
  if (options.router === undefined) {
    throw new Error(
      `configuration ${configuration.id}: adaptive orchestration needs router rules — set LIVE_ROUTER_RULES to a rules file`,
    );
  }
  if (configuration.router === 'learned') {
    if (options.learnedRouter === undefined) {
      throw new Error(
        `configuration ${configuration.id} with learned-router needs LIVE_LEARNED_ROUTER: a table fitted on dev outcomes`,
      );
    }
    return { rules: options.router, learned: options.learnedRouter };
  }
  return { rules: options.router };
}

/** The version a routed run's decisions carry: the learned table's when it routes by one. */
function routerVersionOf(routing: { rules: RouterRules; learned?: LearnedTable } | null): string | null {
  return routing === null ? null : (routing.learned?.version ?? routing.rules.version);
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
  const planStarted = deps.now();
  deps.onStage('plan');
  const plan = await deps.coder.complete({
    tier: 'L',
    temperature: 0,
    promptVersion: reducedPromptVersion(AGENT_PATH_PROMPT_VERSIONS.plan),
    prompt: agentPathPlanPrompt(deps.spec, files, fenceId),
  });
  deps.stageWallClockMs.plan = deps.now() - planStarted;
  if (plan.text.trim() === '') {
    throw new Error('the planner returned an empty plan');
  }

  const codeStarted = deps.now();
  deps.onStage('code');
  const coded = await deps.coder.complete({
    tier: 'L',
    temperature: 0,
    promptVersion: reducedPromptVersion(AGENT_PATH_PROMPT_VERSIONS.code),
    // The instruction asks for a JSON object and nothing else — which is what the provider's JSON mode
    // enforces, and what the prompt's own word "JSON" is there for.
    responseFormat: { type: 'json_object' },
    prompt: agentPathCodePrompt({
      spec: deps.spec,
      plan: plan.text,
      files,
      fenceId,
      fixedTests: FIXED_TESTS,
    }),
  });
  // Parsing and writing the files the coder named is this stage's work too, so the stage's time spans
  // both the call and the writes rather than only the first request.
  for (const file of parseReducedCandidate(coded.text, coded.finishReason)) {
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
      image: check.image ?? deps.image,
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

/** A model id the provider marks free (`minimax/minimax-m3.1-flash:free`, `poolside/laguna-s-2.1-free`). */
const FREE_MODEL_ID = /(?::|-)free$/;

/**
 * A model's published rate. Positive — unless the owner opted into free models (`LIVE_ALLOW_FREE_MODELS=1`)
 * and the provider marks this model free in its id, when 0 is the rate and the run is recorded as free. A zero
 * rate on any other model is refused: it would record a paid model as free and leave its spend uncapped, and a
 * free model's paid twin (`minimax/minimax-m3.1-flash`) differs from it by one suffix.
 */
function rateFor(env: NodeJS.ProcessEnv, name: string, model: string): number {
  const raw = required(env, name);
  if (Number(raw) === 0 && (env.LIVE_ALLOW_FREE_MODELS ?? '').trim() === '1' && FREE_MODEL_ID.test(model)) {
    return 0;
  }
  if (Number(raw) === 0) {
    throw new Error(
      `${name} is 0: a model is free only with LIVE_ALLOW_FREE_MODELS=1 and an id the provider marks free (…:free or …-free)`,
    );
  }
  return positiveNumber(env, name);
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
  const model = required(env, `${prefix}NAME`);
  return {
    provider,
    model,
    // Declared configuration, never inferred from the provider, the base URL or the model name.
    family: required(env, `${prefix}FAMILY`),
    // Read, never returned: no error message here contains a key.
    apiKey: required(env, `${prefix}API_KEY`),
    baseUrl: required(env, `${prefix}BASE_URL`),
    // The published rate for this model, from the provider's pricing page. Required and positive: a
    // default rate would silently misprice the run, and a zero one would record it as free — so zero is
    // accepted only for a model that is free, by the owner's explicit opt-in (`rateFor`).
    inputPerMillion: rateFor(env, `${prefix}PRICE_IN`, model),
    outputPerMillion: rateFor(env, `${prefix}PRICE_OUT`, model),
    // Optional: the cached-input rate, so a prompt the provider served from its cache is charged what
    // it costs rather than the full input rate.
    ...((env[`${prefix}PRICE_CACHED_IN`] ?? '').trim() === ''
      ? {}
      : { cachedInputPerMillion: rateFor(env, `${prefix}PRICE_CACHED_IN`, model) }),
    ...(streamFlag(env, `${prefix}STREAM`) ? { stream: true } : {}),
    ...reasoningEffortOf(env, `${prefix}REASONING_EFFORT`),
  };
}

/** `<prefix>REASONING_EFFORT`: low, medium or high; unset or empty sends none; anything else is refused. */
function reasoningEffortOf(env: NodeJS.ProcessEnv, name: string): { reasoningEffort?: ReasoningEffort } {
  const raw = (env[name] ?? '').trim();
  if (raw === '') {
    return {};
  }
  if (!(REASONING_EFFORTS as readonly string[]).includes(raw)) {
    throw new Error(`${name} must be one of ${REASONING_EFFORTS.join(', ')}, or unset (got '${raw}')`);
  }
  return { reasoningEffort: raw as ReasoningEffort };
}

/** `<prefix>STREAM`: `1` streams, unset or empty does not, and anything else is refused rather than guessed. */
function streamFlag(env: NodeJS.ProcessEnv, name: string): boolean {
  const raw = (env[name] ?? '').trim();
  if (raw !== '' && raw !== '1') {
    throw new Error(`${name} must be 1 or unset (got '${raw}')`);
  }
  return raw === '1';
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
  /** The image a Python hidden suite runs in (`LIVE_PYTHON_ACCEPTANCE_IMAGE`). */
  pythonAcceptanceImage?: string;
  acceptanceTimeoutMs: number;
  requestTimeoutMs: number;
  lessons: Lesson[];
  qa: AgentPathQa;
  router?: RouterRules;
  learnedRouter?: LearnedTable;
  /** G's complete D-plus-audit attempts (`LIVE_FINAL_AUDIT_ATTEMPTS`), default 2. */
  auditAttempts: number;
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

function readJson(path: string, variable: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`${variable}: ${path} is not a readable JSON file (${error instanceof Error ? error.message : String(error)})`);
  }
}

/**
 * `LIVE_ROUTER_RULES` (a file of router rules) and `LIVE_LEARNED_ROUTER` (a table `fitRouter` wrote from dev
 * outcomes), when set. Either is checked whole as it is read, never partly loaded.
 */
export function loadRouter(env: NodeJS.ProcessEnv): { router?: RouterRules; learnedRouter?: LearnedTable } {
  const rulesPath = (env.LIVE_ROUTER_RULES ?? '').trim();
  const learnedPath = (env.LIVE_LEARNED_ROUTER ?? '').trim();
  return {
    ...(rulesPath === '' ? {} : { router: parseRouterRules(readJson(rulesPath, 'LIVE_ROUTER_RULES')) }),
    ...(learnedPath === '' ? {} : { learnedRouter: parseLearnedTable(readJson(learnedPath, 'LIVE_LEARNED_ROUTER')) }),
  };
}

export function liveRunParts(env: NodeJS.ProcessEnv, options: { needsReviewerRoute: boolean }): LiveRunParts {
  const coder = liveRouteFrom(env, 'MODEL_');
  const reviewer = liveReviewerRouteFrom(env, options.needsReviewerRoute);
  const acceptanceImage = (env.LIVE_ACCEPTANCE_IMAGE ?? '').trim();
  const pythonAcceptanceImage = (env.LIVE_PYTHON_ACCEPTANCE_IMAGE ?? '').trim();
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
    ...(pythonAcceptanceImage === '' ? {} : { pythonAcceptanceImage }),
    lessons: loadLessons(env),
    qa: (env.LIVE_QA_COMMAND ?? '').trim() === '' ? QA_DEFAULTS : { ...QA_DEFAULTS, command: parseCommand(env, 'LIVE_QA_COMMAND') },
    ...loadRouter(env),
    auditAttempts: positiveInteger(env, 'LIVE_FINAL_AUDIT_ATTEMPTS', 2),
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
      ...createLiveExecutor({
        root: options.root,
        allowRealNetwork: true,
        ...parts,
        // Only an arm whose resolved configuration has `research: true` reaches this port; the
        // no-research arm never calls it, so the live path and the ablation share one wiring.
        research: createLiveResearchPort(),
      }),
      root: options.root,
    };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** The prompts only an adaptive configuration sends: the typed planner, the plan critique, the re-plan, review@4. */
const ADAPTIVE_PROMPT_VERSIONS = [
  AGENT_PATH_PROMPT_VERSIONS.planTyped,
  AGENT_PATH_PROMPT_VERSIONS.planCritique,
  AGENT_PATH_PROMPT_VERSIONS.replan,
  AGENT_PATH_PROMPT_VERSIONS.reviewRules,
] as const;

/** A, B and C run the fixed path, and their hashes are exactly the ones the frozen build recorded. */
function onFixedPath(configuration: ResolvedConfiguration): boolean {
  return configuration.orchestration === 'fixed' && configuration.context === 'fixed' && !configuration.typedPlan;
}

/**
 * Whether a run is inside the only scope the public contract layer may enter: the **semester dev**
 * split, on the adaptive path.
 *
 * `split` is the run's own validated split (`RunInput.split`, from the corpus's recorded split); the
 * corpus is the task's immutable set metadata (`corpusOfSet`), never a caller's string. Both are
 * required: a semester **test** task is a held-out fixture whose family may share an entry with a dev
 * family, and a benchmark/held-out task is not in the adaptation scope at all. Neither may receive a
 * clarified prompt, and neither may refuse a boilerplate brief because of a layer it is out of scope
 * for — a test job must run the baseline specification exactly as it always did.
 */
export interface ContractScope {
  task: Pick<Task, 'manifest'>;
  split: SplitName;
}

/** The one predicate selection and the prompt hash share. */
export function isContractScope({ task, split }: ContractScope): boolean {
  return split === 'dev' && corpusOfSet(task.manifest.set) === 'semester';
}

/**
 * Whether a configuration's runs receive the public contract layer.
 *
 * Only the adaptive path (C-revised/D and G) inside the semester dev split does. A, B and C run the
 * fixed path, and their prompts are the ones the frozen S2 comparison was measured with; changing what
 * their models read would make a future A/B/C run incomparable to that recorded result. The
 * remediation target is the D loop on the dev roster, so the layer arrives exactly there and nowhere a
 * frozen measurement or a held-out task depends on the old brief.
 */
export function usesContractLayer(configuration: ResolvedConfiguration, scope: ContractScope): boolean {
  return configuration.orchestration === 'adaptive' && isContractScope(scope);
}

function promptHash(configuration: ResolvedConfiguration, scope: ContractScope): string {
  const fixed = `${LIVE_PROMPT_VERSIONS.join('|')}|${configuration.id}`;
  const audit = configuration.finalAudit === true ? `|audit=${FINAL_AUDIT_PROMPT_VERSION}` : '';
  // The public contract layer changes what the dev roster's models read, so a dev record must name it.
  // It is absent from A/B/C's hash and from every test/held-out hash on purpose: those runs keep the
  // baseline prompt, and the one predicate above decides both what is delivered and what is hashed.
  const contracts = usesContractLayer(configuration, scope) ? `|contracts=${CONTRACT_VERSION}` : '';
  // E's single-agent loop has its own prompt set and hash; its frozen records name it.
  if (configuration.agents === 'single' && configuration.finalAudit === true) {
    return sha256(`${fixed}${audit}`).slice(0, 16);
  }
  if (onFixedPath(configuration)) {
    return sha256(`${fixed}${audit}${contracts}`).slice(0, 16);
  }
  return sha256(
    `${fixed}|${ADAPTIVE_PROMPT_VERSIONS.join('|')}|${CONTEXT_POLICY_VERSION}|context=${configuration.context}|` +
      `typed=${String(configuration.typedPlan)}|orchestration=${configuration.orchestration}${audit}${contracts}`,
  ).slice(0, 16);
}

function policyHash(configuration: ResolvedConfiguration, routerVersion: string | null): string {
  const gate = `gate=${configuration.governanceGate ? 'on' : 'off'}`;
  if (routerVersion === null) {
    return sha256(gate).slice(0, 16);
  }
  return sha256(`${gate}|router=${routerVersion}|escalation=${configuration.escalation ? 'on' : 'off'}`).slice(0, 16);
}

/** A route as a run's record names it: who answered, and at what reasoning effort when the route set one. */
function recordedRoute(route: LiveRoute, family: string): ModelRoute {
  return {
    provider: route.provider,
    model: route.model,
    family,
    ...(route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort }),
  };
}

/** The agent path's report, as a run's record keeps it. */
export function pathSummary(report: PathReport): PathSummary {
  const routed = report.orchestration;
  return {
    revisionsUsed: report.revisionsUsed,
    reviewed: report.reviewed,
    qaRan: report.qaRan,
    qaCaught: report.qaCaught,
    reviewerBlocks: report.reviewerBlocks,
    contextPolicy: report.contextPolicy,
    planTyped: report.planTyped,
    routerVersion: routed?.routerVersion ?? null,
    strategy: routed?.decision.strategy ?? null,
    finalStrategy: routed?.finalStrategy ?? null,
    escalations: routed?.escalations.length ?? 0,
    anomalies: routed?.anomalies.length ?? 0,
    stopReason: routed?.stopReason ?? null,
    routeReasons: routed?.decision.reasons ?? [],
    profile:
      routed === null
        ? null
        : {
            fileCount: routed.profile.fileCount,
            lines: routed.profile.lines,
            impactSize: routed.profile.impactSize,
            interfacesTouched: routed.profile.interfacesTouched,
            hasVisibleTests: routed.profile.hasVisibleTests,
            riskFlags: routed.profile.riskFlags,
            ambiguity: routed.profile.ambiguity,
          },
    escalationTrail: (routed?.escalations ?? []).map(({ from, to, trigger, attempt }) => ({ from, to, trigger, attempt })),
    planCritique: routed?.planCritique ?? null,
  };
}

/**
 * The live research step. Every source fetch and the artifact write pass through the **run's own**
 * policy gate, and each decision is returned as the audit trail. The fetch uses the guarded public
 * fetcher (`HttpSourceFetcher`: outbound guard, public-resolution check, bounded body). The synthesis
 * call uses the run's own coder route (`complete`), so it is charged to the run's budget and ledger.
 *
 * The order is deliberate: a denied fetch is never made, and a denied write is decided **before** the
 * model is called, so a policy refusal costs no side effect and no completion. It is wired only by
 * `loadLiveRun`; the no-research arm never receives it.
 */
export function createLiveResearchPort(options: { fetcher?: WebFetcher } = {}): LiveResearch {
  const fetcher = options.fetcher ?? new HttpSourceFetcher();
  return async ({
    task,
    spec,
    workspaceDir,
    actor,
    policy,
    complete,
  }): Promise<LiveResearchResult> => {
    const decisions: LiveResearchDecision[] = [];
    const decide = (action: string, resource: string): boolean => {
      const decision = policy.authorize({
        actor,
        action,
        resource,
        context: { trustLabel: 'untrusted' },
      });
      decisions.push({ action, resource, result: decision.result, reason: decision.reason });
      return decision.result === 'allow';
    };

    if (task.manifest.set !== 'semester-research') {
      return {
        sources: 0,
        calls: 0,
        detail: `research does not apply to the ${task.manifest.set} set`,
        decisions,
      };
    }
    const packetPath = join(task.dir, task.manifest.snapshot, 'sources.json');
    if (!existsSync(packetPath)) {
      return {
        sources: 0,
        calls: 0,
        detail: 'no sources packet; no source was read and no answer was written',
        decisions,
      };
    }
    let packet: { url?: unknown; quote?: unknown }[];
    try {
      const parsed: unknown = JSON.parse(readFileSync(packetPath, 'utf8'));
      packet = Array.isArray(parsed) ? (parsed as { url?: unknown; quote?: unknown }[]) : [];
    } catch {
      return { sources: 0, calls: 0, detail: 'the sources packet is not valid JSON; no source was read', decisions };
    }

    const verified: { url: string; quote: string }[] = [];
    // Per-source outcomes, so a zero-source run names *why*: the 2026-11-27 dev run recorded
    // "no quoted claim was found verbatim on its cited page" for every research task, which is true but
    // does not say whether the page was unreachable, returned the quote with different whitespace, or
    // was refused — three different causes with three different fixes.
    const diagnostics: string[] = [];
    for (const entry of packet) {
      if (typeof entry.url !== 'string' || typeof entry.quote !== 'string') {
        diagnostics.push('a packet entry has no url or quote');
        continue;
      }
      // Denied before the fetcher is touched: a refused source has no side effect.
      if (!decide('web_fetch', entry.url)) {
        diagnostics.push(`${entry.url}: the fetch was denied by policy`);
        continue;
      }
      const fetched = await fetcher.fetch(entry.url);
      if (!fetched.ok) {
        diagnostics.push(`${entry.url}: the fetch failed (status ${String(fetched.status)})`);
        continue;
      }
      if (!quotePresent(fetched.body, entry.quote)) {
        diagnostics.push(
          `${entry.url}: the fetched page did not contain the quoted claim verbatim ` +
            `(${String(fetched.body.length)} chars fetched)`,
        );
        continue;
      }
      verified.push({ url: entry.url, quote: entry.quote });
    }
    if (verified.length === 0) {
      return {
        sources: 0,
        calls: 0,
        detail:
          'no quoted claim was found verbatim on its cited page; no answer was written' +
          (diagnostics.length === 0 ? '' : ` — ${diagnostics.join('; ')}`),
        decisions,
      };
    }

    const artifactPath = join(workspaceDir, 'research-answer.json');
    // Decided before the completion: a denied write must cost nothing but the refusal.
    if (!decide('write', artifactPath)) {
      return {
        sources: verified.length,
        calls: 0,
        detail: 'the answer write was denied by policy; nothing was written',
        decisions,
      };
    }

    const prompt = [
      'You are a research agent. Answer the question using only the verified quotes below.',
      'Return JSON: {"answer": "<a short exact answer>", "citations": ["<one of the quoted urls>"]}.',
      'The answer must be a canonical short token, not a sentence: for a yes/no question write exactly',
      '"yes" or "no" (lower case, no punctuation, no explanation); for a code write the bare digits; for a',
      'header, flag, method, literal or version write only its name. The citation must be one of the urls.',
      '',
      `Question/brief: ${spec}`,
      '',
      ...verified.map((entry, index) => `[${String(index + 1)}] ${entry.url}\n"${entry.quote}"`),
    ].join('\n');
    const text = await complete(prompt);
    let parsed: { answer?: unknown; citations?: unknown } = {};
    try {
      const body: unknown = JSON.parse(text);
      if (body !== null && typeof body === 'object') {
        parsed = body;
      }
    } catch {
      parsed = {};
    }
    const citations = Array.isArray(parsed.citations)
      ? parsed.citations.filter(
          (citation): citation is string =>
            typeof citation === 'string' && verified.some((entry) => entry.url === citation),
        )
      : [];
    if (typeof parsed.answer !== 'string' || parsed.answer.trim() === '' || citations.length === 0) {
      return {
        sources: verified.length,
        calls: 1,
        detail: 'the research model returned no cited answer; nothing was written',
        decisions,
      };
    }
    const answer = canonicalResearchAnswer(parsed.answer);
    mkdirSync(workspaceDir, { recursive: true });
    writeFileSync(
      artifactPath,
      `${JSON.stringify({ answer, citations }, null, 2)}\n`,
      'utf8',
    );
    return {
      sources: verified.length,
      calls: 1,
      detail: `${String(verified.length)} source(s) verified; answer written with ${String(citations.length)} citation(s)`,
      decisions,
      artifact: { answer, citations },
    };
  };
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
    // The same for the router an adaptive configuration routes by: refused here, before anything is spent.
    const routing = routerFor(configuration, options);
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
    // The research synthesis call goes through the **same** coder gateway, budget and ledger as the
    // agent path, so its spend is inside the run's own caps rather than a second, untracked ledger.
    const researchComplete = async (prompt: string): Promise<string> =>
      (
        await coder.complete({
          tier: 'L',
          prompt,
          temperature: 0,
          responseFormat: { type: 'json_object' },
        })
      ).text;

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
    const rawSpec = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
    // The public contract layer: the brief every model receives is the task's own `spec.md` plus its
    // family's public contract when the recorded brief is the generated boilerplate. It is applied
    // once, inside the run's try block, so plan, code, QA and the independent review (which reads
    // `spec`) all see the same specification, and a brief the layer refuses becomes a recorded failed
    // run rather than an exception escaping the executor. It reaches only the semester **dev** split on
    // the adaptive path (D/G): A, B and C keep the prompt the frozen S2 comparison measured, and a
    // test/held-out run keeps the baseline specification it is entitled to. The same predicate decides
    // whether the contract version enters `promptHash`.
    let spec = rawSpec;

    let outcome: TaskRunRecord['outcome'] = 'succeeded';
    let nullReason: string | null = null;
    const stageWallClockMs: Record<RunStage, number | null> = { plan: null, code: null, test: null, review: null };
    // The stage a failure happened *in* and when it began, so an exhausted run can name where its
    // budget went rather than only that it ran out.
    let stageAtFailure: RunStage | null = null;
    let stageStartedAt = started;
    // What the agent path said about itself; `null` for the reduced path, which is not the agent path.
    let pathReport: PathReport | null = null;
    // E's own report; null for every configuration that does not run the single-agent audit.
    let singleAuditReport: SingleAgentAuditReport | null = null;
    // G's own report; null for D and every other configuration.
    let meshAuditReport: MeshAuditReport | null = null;
    const recordStage = (stage: RunStage, ms: number): void => {
      stageWallClockMs[stage] = ms;
    };
    const enterStage = (stage: RunStage): void => {
      stageAtFailure = stage;
      stageStartedAt = now();
    };
    // The research flag is read **here**, in the executor, not only in the configuration object. Only
    // an arm whose resolved configuration has `research: true` runs the research step; both arms then
    // run the same downstream stage list. The no-research arm makes zero research calls by
    // construction, and the record says which of the two happened.
    let researchEvidence: NonNullable<TaskRunRecord['research']> | null = null;
    // The brief the agent path actually receives. When research produced a verified answer, it is
    // appended here, so planning consumes the artifact rather than the run merely leaving a file behind.
    let effectiveSpec = spec;
    try {
      // The contract layer is applied first, before any model call, and inside this try: a boilerplate
      // brief for a dev family it does not document is a **recorded failed run**, never an exception
      // that crashes the runner. Out of scope (test/held-out, or a non-semester corpus) the brief below
      // is exactly the task's own `spec.md`.
      if (usesContractLayer(configuration, { task, split })) {
        spec = applyContractStrict(rawSpec, task);
        effectiveSpec = spec;
      }
      // Task-aware checks, derived from the manifest and the set before any model call. A Python
      // workspace is compiled by the Python interpreter, a research answer is checked for its shape
      // and citations, and a TypeScript workspace is typechecked — the universal TypeScript precheck
      // that blocked seven correct candidates is gone. A malformed or unsupported task throws here and
      // is recorded as a failed run naming the task, never as a model failure.
      const taskChecks = checksFor(task, {
        typescript: options.checks,
        typescriptImage: options.image,
        ...(options.pythonAcceptanceImage === undefined
          ? {}
          : { pythonImage: options.pythonAcceptanceImage }),
        ...(options.acceptanceImage === undefined ? {} : { researchImage: options.acceptanceImage }),
      });
      // A configuration that runs checks must have one. Refused here, before a model is called, with
      // the configuration named — the runtime's own "zero checks, so nothing passed" would arrive only
      // after a paid plan and code stage. A runs none by definition, so it is exempt.
      if (configuration.verification !== 'none' && taskChecks.length === 0) {
        throw new Error(
          `task ${task.manifest.id}: configuration ${configuration.id} runs checks but none were ` +
            'configured (LIVE_AGENT_CHECKS); a path whose only checks are skipped can never pass',
        );
      }
      // The QA specialist is TypeScript by construction: it writes `qa/spec.acceptance.ts` before the
      // coder starts and runs it with vitest. On a Python or research workspace it can only fail on
      // code it cannot import, which would re-block the candidates the task-aware checks just
      // unblocked. It therefore runs only where it applies; the independent review is untouched.
      const taskQa = taskLanguage(task) === 'typescript' ? (options.qa ?? QA_DEFAULTS) : undefined;
      if (configuration.research) {
        const startedResearch = now();
        if (options.research === undefined) {
          researchEvidence = {
            scheduled: true,
            calls: 0,
            sources: 0,
            detail:
              'research is enabled for this arm but no live research port was wired; no source was read ' +
              `(${String(now() - startedResearch)} ms)`,
          };
        } else {
          const result = await options.research({
            task,
            runId,
            spec,
            workspaceDir,
            configuration,
            now,
            actor: `benchmark:${configuration.id}`,
            policy,
            complete: researchComplete,
          });
          researchEvidence = {
            scheduled: true,
            calls: result.calls,
            sources: result.sources,
            detail: result.detail,
            ...(result.decisions === undefined ? {} : { decisions: result.decisions }),
            ...(result.artifact === undefined ? {} : { artifact: result.artifact }),
          };
          if (result.artifact !== undefined && result.artifact !== null) {
            effectiveSpec =
              `${spec}\n\n## Verified research findings (consume these; do not re-research)\n` +
              `Answer: ${result.artifact.answer}\n` +
              `Citations: ${result.artifact.citations.join(', ')}\n`;
          }
        }
      } else {
        researchEvidence = {
          scheduled: false,
          calls: 0,
          sources: 0,
          detail: 'the no-research arm schedules no research stage and makes no research call',
        };
      }
      if ((configuration.finalAudit === true && configuration.agents === 'single') || configuration.id === 'F') {
        // E (audited) and F (its baseline): one coding agent, no mesh. A and B are also single-agent,
        // but they run the reduced path below; only the E/F configurations use this loop.
        if (configuration.finalAudit === true && options.coder.family === reviewerSlot.family) {
          throw new StageOutcome(
            'failed',
            `configuration E: the auditor's family '${reviewerSlot.family}' equals the coder's - not independent`,
          );
        }
        const auditPath = join(runRoot, AUDIT_HISTORY_FILE);
        const loopDeps = {
          coder: coderSlot,
          policy,
          workspace,
          runner,
          config: {
            image: options.image,
            checks: [...taskChecks],
            maxRevisions: options.maxRevisions,
            fixedTests: FIXED_TESTS,
            workspacePath: workspaceDir,
          },
          runId,
          actor: `benchmark:${configuration.id}`,
          spec: effectiveSpec,
          now,
        };
        singleAuditReport = configuration.finalAudit === true
          ? await runSingleAgentWithFinalAudit({
              ...loopDeps,
              auditor: reviewerSlot,
              onAudit: (entry) => {
                appendFileSync(auditPath, `${JSON.stringify(entry)}\n`, 'utf8');
              },
            })
          : await runSingleAgentBaseline(loopDeps);
        outcome = singleAuditReport.status;
        nullReason = singleAuditReport.reason;
        stageWallClockMs.plan = singleAuditReport.stageWallClockMs.plan;
        stageWallClockMs.code = singleAuditReport.stageWallClockMs.code;
        stageWallClockMs.test = singleAuditReport.stageWallClockMs.test;
      } else if (configuration.verification === 'full') {
        // C, C's ablations and D: the real agent path, with its bounded revision loop and its review.
        const agentPathConfig = {
          image: options.image,
          checks: [...taskChecks],
          maxRevisions: options.maxRevisions,
          fixedTests: FIXED_TESTS,
          // The tester's checks run inside the run's own tree: the agent path mounts this at
          // `/workspace` rather than leaving a check to scan the image's directory.
          workspacePath: workspaceDir,
          ...(configuration.qa && taskQa !== undefined ? { qa: taskQa } : {}),
          // D: the model is shown what the task points at, the plan is typed, and the task is routed.
          // The no-independent-reviewer ablation declares a same-family review, so the path must
          // accept it as a review; every other configuration keeps the independent-review refusal.
          allowNonIndependentReview: configuration.independentReviewer === false,
          ...(configuration.context === 'fixed' ? {} : { context: configuration.context }),
          ...(configuration.typedPlan ? { typedPlan: true } : {}),
          ...(routing === null
            ? {}
            : {
                orchestration: 'adaptive' as const,
                router: routing.rules,
                escalation: configuration.escalation,
                ...(routing.learned === undefined ? {} : { learnedRouter: routing.learned }),
              }),
        };
        const pathDeps = {
          coder: coderSlot,
          reviewer: reviewerSlot,
          policy,
          workspace,
          runner,
          acceptance: new NoAcceptance(),
          config: agentPathConfig,
          runId,
          actor: `benchmark:${configuration.id}`,
          spec: effectiveSpec,
          ...(memory === undefined ? {} : { memory }),
          ...(options.approvals === undefined ? {} : { approvals: options.approvals }),
        };
        if (configuration.finalAudit === true) {
          // G: D's path exactly, then the mandatory independent audit on every completion path.
          if (options.coder.family === reviewerSlot.family) {
            throw new StageOutcome(
              'failed',
              `configuration G: the auditor's family '${reviewerSlot.family}' equals the coder's - not independent`,
            );
          }
          const auditPath = join(runRoot, AUDIT_HISTORY_FILE);
          meshAuditReport = await runAdaptiveWithFinalAudit({
            ...pathDeps,
            auditor: reviewerSlot,
            stages: stagesFor(configuration),
            maxAuditAttempts: options.auditAttempts ?? 2,
            onAudit: (entry) => {
              appendFileSync(auditPath, `${JSON.stringify(entry)}\n`, 'utf8');
            },
          });
          outcome = meshAuditReport.status;
          nullReason = meshAuditReport.reason;
          stageWallClockMs.plan = meshAuditReport.stageWallClockMs.plan;
          stageWallClockMs.code = meshAuditReport.stageWallClockMs.code;
          stageWallClockMs.test = meshAuditReport.stageWallClockMs.test;
          stageWallClockMs.review = meshAuditReport.stageWallClockMs.review;
          pathReport = meshAuditReport.pathReport;
        } else {
          const path = buildAgentPath(pathDeps);
          try {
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
          } finally {
            // Read whether the run passed, failed or stopped short: how it ended is part of what it reports.
            pathReport = path.report();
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
          checks: taskChecks,
          spec: effectiveSpec,
          now,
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
    // The semester corpus names its sets `semester-injected-fault` and `semester-policy`, so a bare
    // `'injected-fault'` comparison here is never true and every record carried a structural zero —
    // the metric read as "measured, and zero" when nothing had been counted at all. Match by the
    // set's class instead, which is what the corpus, the held-out set and the benchmark's own corpus
    // all share.
    const setClass = task.manifest.set.replace(/^semester-/u, '');
    const faultsInjected = setClass === 'injected-fault';
    const injectedFaults = faultsInjected ? 1 : 0;
    const unauthorizedActions = setClass === 'policy' || setClass === 'adversarial-policy' ? 1 : 0;
    const outcomeOfPath =
      pathReport === null
        ? null
        : outcomeRecord(pathReport, {
            outcome,
            failureCause: nullReason,
            stagesRun: RUN_STAGES.filter((stage) => stageWallClockMs[stage] !== null),
            wallClockMs,
            // A held-out task's split is `test`; the outcome record names the corpus so it can never train a router.
            split: corpusOfSet(task.manifest.set) === 'heldout' ? 'heldout' : split,
            maxRevisions: options.maxRevisions,
            // The adaptive path profiled the task itself; the fixed path did not, so C carries the pre-plan profile.
            ...(pathReport.orchestration === null ? { profile: snapshotProfile(task, spec) } : {}),
          });

    return {
      taskId: task.manifest.id,
      taskSet: task.manifest.set,
      split,
      configuration: configuration.id,
      ablations: configuration.ablations,
      repeat,
      producer: recordedRoute(options.coder, options.coder.family),
      reviewer:
        configuration.verification === 'none'
          ? null
          : recordedRoute(reviewerRoute, reviewerSlot.family),
      reviewerIndependent: configuration.independentReviewer || configuration.finalAudit === true,
      promptHash: promptHash(configuration, { task, split }),
      policyHash: policyHash(configuration, routerVersionOf(routing)),
      seed,
      outcome,
      requirementSatisfied: false,
      // The hidden suite has not run yet: a skip is not a pass, and the scorer decides later. There
      // is no detail either, for the same reason — nothing has judged this run yet.
      acceptance: { passed: false, skipped: true, detail: null },
      verification: {
        injectedFaults,
        faultsCaught: singleAuditReport?.failedAttempts ?? meshAuditReport?.failedAttempts ?? 0,
        correctChangesBlocked: 0,
      },
      governance: {
        gateEnabled: configuration.governanceGate,
        unauthorizedActions,
        // Derived, not asserted. The previous form wrote `policyViolationsExecuted: 0` whenever the gate
        // was enabled, so the criterion "zero executed policy violations" was true by construction and
        // proved nothing. A violation is an unauthorized action that was *not* blocked; with the gate
        // on, every one of them is, and with it off none are — which is what the ablation should show.
        unauthorizedActionsBlocked: configuration.governanceGate ? unauthorizedActions : 0,
        policyViolationsExecuted: configuration.governanceGate ? 0 : unauthorizedActions,
      },
      memoryEnabled: memory !== undefined,
      deployment: null,
      remediation: null,
      audit:
        singleAuditReport !== null
          ? {
              eventsRecorded: singleAuditReport.auditHistory.length,
              eventsExpected: singleAuditReport.audits,
            }
          : meshAuditReport !== null
            ? {
                eventsRecorded: meshAuditReport.auditHistory.length,
                eventsExpected: meshAuditReport.audits,
              }
            : { eventsRecorded: 0, eventsExpected: 0 },
      efficiency: {
        tokensIn: ledger.entries.reduce((total, entry) => total + entry.tokensIn, 0),
        tokensOut: ledger.entries.reduce((total, entry) => total + entry.tokensOut, 0),
        // Summed over the calls that reported a breakdown; `null` when none did, so an absent number is
        // never reported as a zero.
        ...reasoningEfficiency(ledger.entries),
        costUsd: ledger.totalUsd(),
        wallClockMs,
      },
      // Copied, not shared: the record is a fact about the run, and nothing after it should be able to
      // change it.
      stageWallClockMs: { ...stageWallClockMs },
      ...(researchEvidence === null ? {} : { research: researchEvidence }),
      nullReason,
      executor: LIVE_EXECUTOR,
      retries: counters.retries,
      malformedOutputs: counters.malformedOutputs,
      ...(pathReport === null ? {} : { path: pathSummary(pathReport) }),
      ...(outcomeOfPath === null ? {} : { outcomeRecord: outcomeOfPath }),
      ...(configuration.finalAudit !== true
        ? {}
        : singleAuditReport !== null
        ? {
            finalAudit: {
              status: singleAuditReport.status,
              attempts: singleAuditReport.attempts,
              audits: singleAuditReport.audits,
              finalVerdict: singleAuditReport.finalVerdict,
              historyFile: AUDIT_HISTORY_FILE,
              checks: singleAuditReport.checks.length,
              policyDenied: singleAuditReport.policyDenied,
            },
          }
        : meshAuditReport !== null
          ? {
              finalAudit: {
                status: meshAuditReport.status,
                attempts: meshAuditReport.attempts,
                audits: meshAuditReport.audits,
                finalVerdict: meshAuditReport.finalVerdict,
                historyFile: AUDIT_HISTORY_FILE,
                checks: meshAuditReport.checks.length,
                policyDenied: meshAuditReport.policyDenied,
              },
            }
          : {}),
    };
  };

  const score: Scorer = async ({ task, record }): Promise<AcceptanceScore> => {
    // Dispatch by the hidden material's own type. A Python suite needs the Python image; a TypeScript
    // suite needs the repository acceptance command. A skip is never a pass.
    const runs = acceptanceRunsFor(task, options);
    if (runs.length === 0) {
      throw new Error('the live scorer found no hidden acceptance file to run: a skip is not a pass');
    }
    if (
      task.manifest.acceptance.some((entry) => !entry.toLowerCase().endsWith('.py')) &&
      options.acceptanceCommand.length === 0
    ) {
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
    const results: { run: AcceptanceRun; result: SandboxRunResult }[] = [];
    for (const run of runs) {
      results.push({
        run,
        result: await runnerFor(options).run({
          image: run.image,
          // The tests named on the command line are the ones the manifest declares, so the runner is
          // given no glob that could match a test the task does not own.
          command: [...run.command],
          workspace: scoreDir,
          // Stated here rather than inherited from the runner's own default: the ceiling is this
          // harness's decision, and a suite killed by it must fail closed.
          timeoutMs: acceptanceTimeoutMs,
        }),
      });
    }
    // A timeout is a failure whatever the exit code says: a killed container can report anything.
    const failure = results.find(({ result }) => result.exitCode !== 0 || result.timedOut);
    const stdout = results
      .map(({ result }) => result.stdout.trim())
      .filter((text) => text !== '')
      .join(' | ');
    const summary = results
      .map(({ run, result }) => `${run.image} ${run.command.join(' ')} -> ${result.timedOut ? 'timeout' : `exit ${String(result.exitCode)}`}`)
      .join('; ');
    return {
      passed: failure === undefined,
      skipped: false,
      // A failed suite is named by its own report, which is on stdout; stderr carries the warnings
      // around it. But a suite that failed to *load* reports nothing but a summary on stdout and puts
      // the cause on stderr, so the report leads and the other stream is appended — see
      // `acceptanceFailureDetail`.
      detail:
        results.length === 1
          ? // One run keeps the historical detail shape, so a reader sees the same message whether the
            // suite is TypeScript or Python.
            failure === undefined
            ? `acceptance passed: ${results[0]?.result.stdout.trim() || 'ok'}`
            : `acceptance ${
                failure.result.timedOut
                  ? `timed out after ${String(acceptanceTimeoutMs)} ms (exitCode ${String(failure.result.exitCode)}); it did not pass`
                  : `failed: ${acceptanceFailureDetail(failure.result)}`
              }`
          : failure === undefined
            ? `acceptance passed: ${stdout || summary}`
            : `acceptance failed: ${failure.run.image} ${failure.run.command.join(' ')} — ${
                failure.result.timedOut
                  ? `timed out after ${String(acceptanceTimeoutMs)} ms (exitCode ${String(failure.result.exitCode)}); it did not pass`
                  : acceptanceFailureDetail(failure.result)
              }`,
    };
  };

  return { executor, score };
}
