import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { ArchitecturePipeline } from '@buildasaas/architecture';
import type { Phase4Result } from '@buildasaas/architecture';
import { ConceptPipeline } from '@buildasaas/concepts';
import type { Concept, Phase2Result } from '@buildasaas/concepts';
import {
  ResearchPipeline,
  admitFinding,
  buildSearchProviders,
  canonicalizeUrl,
  clusterComplaints,
  draftSpecification,
  extractWithModel,
  planQueries,
  reconcileDissent,
  renderSpecification,
  searchProviderChain,
  searchWithFallback,
  selectSources,
} from '@buildasaas/research';
import type {
  AdmittedFinding,
  AxisDeriver,
  Citation,
  ExtractionModel,
  Finding,
  Opportunity,
  Problem,
  RawDoc,
  ResearchRecord,
  SearchCandidate,
  SearchProvider,
  SearchProviderChoice,
  SearchQuery,
  SearchTransport,
  Source,
  SourceCategory,
  WebFetcher,
  WebFetchResult,
} from '@buildasaas/research';
import type {
  KnowledgeItem,
  Observation,
  PromotionSignals,
  ReconcileInput,
} from '@buildasaas/memory';
import { ARTIFACT_VERSION, StageOutcome } from '@buildasaas/runtime';
import type {
  ApprovalHandoff,
  ArtifactKind,
  ArtifactOf,
  ArtifactStore,
  Authorizer,
  ProductHandoffArtifact,
  ResearchDiscoveryArtifact,
  ResearchDiscoveryCandidate,
  ResearchDiscoverySource,
  ResearchReportArtifact,
  ResearchSourceOutcome,
  StageArtifact,
  StageContext,
  StageHandler,
} from '@buildasaas/runtime';

import { SCOPE_GATE, adoptionOperation, briefDigest } from './adopted-scope.js';
import type { ScopeRecorder } from './adopted-scope.js';
import { runWorkspaceSegment } from './agent-path.js';
import { ARTIFACTS_FILE, FileArtifactStore } from './artifact-file.js';

/**
 * The research path: Phase 1 (`docs/ROADMAP.md`) as the stages a running worker executes —
 * scope → discover → collect → normalize → score — over sources the agent finds itself or the operator
 * supplies.
 *
 * - **The agent finds its own sources.** `discover` plans the queries with one bounded model call, runs
 *   them through a search provider (DuckDuckGo result pages need no key; Brave and Tavily are optional),
 *   ranks and filters the results, and **freezes** them in a `research-discovery` artifact before
 *   anything is fetched. `collect` reads that record rather than searching again: a search is not
 *   reproducible, so the run fetches exactly what it chose the first time.
 * - **Every fetch is authorised first**, per host, as the deny-by-default `web_fetch` action, and goes
 *   through a fetcher that honours robots.txt, re-validates every redirect and refuses a name that
 *   resolves to a private address (`HttpSourceFetcher`, `PoliteFetcher`). Search itself is authorised as
 *   `web_search` for the provider's own hosts, and those hosts are fixed — no base URL comes from the UI.
 * - **A search result is not evidence.** Snippets and result titles only rank candidates. The model may
 *   only **point at** a fetched page: extraction keeps a record only when its quote is found verbatim in
 *   that page's text (`extractWithModel`), and what it dropped is counted and reported.
 * - **Every claim names its sources** — the score stage resolves each problem's evidence to the URLs it
 *   was read from, writes a `research-report` artifact for the Sources tab, and reports the Phase 1 gate
 *   (every claim sourced) with the result.
 *
 * What it does not do yet, stated rather than implied: it does not follow links inside a fetched page, it
 * does not parse PDFs, the scope is not held for a human approval before collection, and the results
 * live in the run's artifacts rather than the research tables.
 */
export const RESEARCH_STAGES = ['scope', 'discover', 'collect', 'normalize', 'score'] as const;

/**
 * The optional stage between `score` and `specify`: a concept is generated from the ranked problems,
 * hard-filtered, scored on the concept axes and ranked, and the top one seeds the specification that
 * follows. This is the proposal's Concept stage in the real chain, not the separate `phases` generator.
 */
export const RESEARCH_CONCEPT_STAGE = 'concept';

/**
 * The optional final stage: a build brief drafted from the selected concept, every requirement citing
 * the quotes it rests on, and raised for a human to approve as a scope. Registered beside the others, and
 * run only when a research request asks for it.
 */
export const RESEARCH_SPEC_STAGE = 'specify';

/** The approval gate a drafted scope is raised under. */
export const RESEARCH_SCOPE_GATE = SCOPE_GATE;

/**
 * The approval gate the **research plan** is raised under, before any source is collected. This is the
 * proposal's "human approves the scope before collection" rule: the operator approves what will be read,
 * not only the brief that is drafted afterwards. Without this, a denial could only arrive after the system
 * had already searched and fetched.
 */
export const RESEARCH_PLAN_GATE = 'research.plan';

export const SOURCE_CATEGORIES: readonly SourceCategory[] = [
  'market',
  'industry',
  'competitor',
  'regulation',
  'community',
  'review',
  'trend',
  'job',
];

export interface ResearchWorkerConfig {
  /** The most sources one run may fetch; also the span the form offers. */
  maxSources: number;
  /** Which search provider the agent uses, and the optional key for a keyed one. */
  provider: SearchProviderChoice;
  searchApiKey: string | null;
  /** A configured fallback to DuckDuckGo when a keyed provider fails. Recorded in the artifact. */
  allowSearchFallback: boolean;
  duckduckgoEnabled: boolean;
  /** Defaults the form and the request inherit. */
  timeframe: string;
  includeDomains: string[];
  excludeDomains: string[];
  /** Bounds on discovery: queries per round, rounds, and sources kept from one host. */
  maxQueries: number;
  maxRounds: number;
  perHost: number;
  /** Where per-run artifacts are kept, when the worker has a writable root. */
  artifactsRoot: string | null;
  /**
   * The no-Research ablation switch (`RESEARCH_ENABLED=0`). Absent means enabled. When false, the
   * research stages refuse before dispatching a search, fetching a page, synthesising a finding or
   * ingesting anything into knowledge; every non-research stage still runs.
   */
  enabled?: boolean;
}

/**
 * One run's research artifacts, kept beside the run's own directory exactly as the agent path keeps
 * its plan/build records (`<root>/runs/<segment>/artifacts.jsonl`).
 *
 * A single store routes by run id, so the ports take one `ArtifactStore` rather than a factory and the
 * discovery record of run A can never be read for run B: each run has its own file, and
 * `FileArtifactStore` refuses a mismatched id as well.
 */
export class ResearchArtifactStore implements ArtifactStore {
  constructor(private readonly root: string) {}

  append(runId: string, artifact: StageArtifact): Promise<void> {
    return this.storeFor(runId).append(runId, artifact);
  }

  latest<K extends ArtifactKind>(runId: string, kind: K): Promise<ArtifactOf<K> | null> {
    return this.storeFor(runId).latest(runId, kind);
  }

  private storeFor(runId: string): FileArtifactStore {
    const dir = join(this.root, 'runs', runWorkspaceSegment(runId));
    mkdirSync(dir, { recursive: true });
    return new FileArtifactStore(join(dir, ARTIFACTS_FILE), runId);
  }
}

/** The default a run uses when nothing says otherwise, and the cap the contract also enforces. */
export const DEFAULT_RESEARCH_MAX_SOURCES = 12;
export const RESEARCH_MAX_SOURCES_CAP = 25;
export const DEFAULT_RESEARCH_MAX_QUERIES = 8;
export const DEFAULT_RESEARCH_MAX_ROUNDS = 2;
export const DEFAULT_RESEARCH_PER_HOST = 2;

function listValue(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry !== '');
}

/**
 * `RESEARCH_PATH=1` registers the stages; anything else registers nothing.
 *
 * The source cap is one number here, read from Settings: `RESEARCH_MAX_SOURCES` defaults to 12 and may
 * not exceed 25, which is the same ceiling the contract and the form use. The previous mismatch — the
 * form accepting 25 while the worker refused more than 12 — is the trap this closes.
 */
export function loadResearchConfig(
  env: NodeJS.ProcessEnv = process.env,
): ResearchWorkerConfig | undefined {
  if ((env.RESEARCH_PATH ?? '').trim() !== '1') {
    return undefined;
  }
  const raw = (env.RESEARCH_MAX_SOURCES ?? '').trim();
  const maxSources = raw === '' ? DEFAULT_RESEARCH_MAX_SOURCES : Number(raw);
  if (!Number.isInteger(maxSources) || maxSources < 1) {
    throw new Error(`RESEARCH_MAX_SOURCES must be an integer >= 1 (got '${raw}')`);
  }
  if (maxSources > RESEARCH_MAX_SOURCES_CAP) {
    throw new Error(
      `RESEARCH_MAX_SOURCES must be at most ${String(RESEARCH_MAX_SOURCES_CAP)} (got '${raw}')`,
    );
  }
  const providerRaw = (env.SEARCH_PROVIDER ?? '').trim().toLowerCase();
  const provider: SearchProviderChoice =
    providerRaw === 'duckduckgo' || providerRaw === 'brave' || providerRaw === 'tavily'
      ? providerRaw
      : providerRaw === 'none'
        ? 'none'
        : 'auto';
  const queries = (env.RESEARCH_MAX_QUERIES ?? '').trim();
  const maxQueries = queries === '' ? DEFAULT_RESEARCH_MAX_QUERIES : Number(queries);
  if (!Number.isInteger(maxQueries) || maxQueries < 1 || maxQueries > 8) {
    throw new Error(`RESEARCH_MAX_QUERIES must be an integer between 1 and 8 (got '${queries}')`);
  }
  const roundsRaw = (env.RESEARCH_MAX_ROUNDS ?? '').trim();
  const maxRounds = roundsRaw === '' ? DEFAULT_RESEARCH_MAX_ROUNDS : Number(roundsRaw);
  if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > 2) {
    throw new Error(`RESEARCH_MAX_ROUNDS must be 1 or 2 (got '${roundsRaw}')`);
  }
  const perHostRaw = (env.RESEARCH_PER_HOST ?? '').trim();
  const perHost = perHostRaw === '' ? DEFAULT_RESEARCH_PER_HOST : Number(perHostRaw);
  if (!Number.isInteger(perHost) || perHost < 1 || perHost > 5) {
    throw new Error(`RESEARCH_PER_HOST must be an integer between 1 and 5 (got '${perHostRaw}')`);
  }
  const apiKey = (env.SEARCH_API_KEY ?? '').trim();
  const artifactsRoot = ((env.RESEARCH_ARTIFACT_ROOT ?? env.AGENT_PATH_ROOT) ?? '').trim();
  const enabledRaw = (env.RESEARCH_ENABLED ?? '1').trim();
  if (enabledRaw !== '0' && enabledRaw !== '1') {
    throw new Error(`RESEARCH_ENABLED must be '0' or '1' (got '${enabledRaw}')`);
  }
  return {
    enabled: enabledRaw !== '0',
    maxSources,
    provider,
    searchApiKey: apiKey === '' ? null : apiKey,
    allowSearchFallback: (env.SEARCH_ALLOW_FALLBACK ?? '1').trim() !== '0',
    duckduckgoEnabled: (env.SEARCH_DUCKDUCKGO ?? '1').trim() !== '0',
    timeframe: (env.RESEARCH_TIMEFRAME ?? '').trim(),
    includeDomains: listValue(env.RESEARCH_INCLUDE_DOMAINS),
    excludeDomains: listValue(env.RESEARCH_EXCLUDE_DOMAINS),
    maxQueries,
    maxRounds,
    perHost,
    artifactsRoot: artifactsRoot === '' ? null : artifactsRoot,
  };
}

export interface ResearchDiscoveryOptions {
  mode: 'auto' | 'supplied' | 'mixed';
  provider: SearchProviderChoice;
  maxSources: number;
  timeframe: string;
  includeDomains: string[];
  excludeDomains: string[];
}

export interface ResearchParams {
  goal: string;
  market: string;
  geography: string[];
  timeframe: string;
  sources: { url: string; category: SourceCategory }[];
  discovery: ResearchDiscoveryOptions;
}

function stringList(value: unknown, cap: number): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
    .map((entry) => entry.trim().toLowerCase())
    .slice(0, cap);
}

/**
 * The run's request, validated: a malformed one is a confirmed failure that names what is wrong.
 *
 * Sources are optional now, but the two ways of getting them cannot both be absent: `supplied` mode
 * without a source is refused here, and `auto`/`mixed` without a search provider is refused by the
 * `discover` stage, which is where the provider configuration is known.
 */
export function parseResearchParams(
  params: Record<string, unknown>,
  maxSources: number,
  defaults: Partial<ResearchDiscoveryOptions> = {},
): ResearchParams {
  const text = (name: string): string => {
    const value = params[name];
    if (typeof value !== 'string' || value.trim() === '') {
      throw new StageOutcome('failed', `research: params.${name} must be a non-empty string`);
    }
    return value.trim();
  };
  const raw = Array.isArray(params.sources) ? params.sources : [];
  if (raw.length > maxSources) {
    throw new StageOutcome(
      'failed',
      `research: ${String(raw.length)} sources requested, at most ${String(maxSources)} per run`,
    );
  }
  const sources = raw.map((entry, index) => {
    const source = (entry ?? {}) as { url?: unknown; category?: unknown };
    const category = SOURCE_CATEGORIES.find((known) => known === source.category) ?? 'market';
    if (typeof source.url !== 'string' || !/^https:\/\//i.test(source.url.trim())) {
      throw new StageOutcome('failed', `research: source ${String(index + 1)} needs an https url`);
    }
    return { url: source.url.trim(), category };
  });
  const geography = Array.isArray(params.geography)
    ? params.geography.filter(
        (entry): entry is string => typeof entry === 'string' && entry.trim() !== '',
      )
    : [];
  const discoveryRaw =
    typeof params.discovery === 'object' && params.discovery !== null
      ? (params.discovery as Record<string, unknown>)
      : {};
  const mode =
    discoveryRaw.mode === 'auto' || discoveryRaw.mode === 'supplied' || discoveryRaw.mode === 'mixed'
      ? discoveryRaw.mode
      : sources.length > 0
        ? 'supplied'
        : 'auto';
  if (mode === 'supplied' && sources.length === 0) {
    throw new StageOutcome(
      'failed',
      'research: params.sources must name at least one {url, category} when the run uses the list it was given',
    );
  }
  const providerRaw =
    discoveryRaw.provider === 'auto' ||
    discoveryRaw.provider === 'duckduckgo' ||
    discoveryRaw.provider === 'brave' ||
    discoveryRaw.provider === 'tavily'
      ? discoveryRaw.provider
      : (defaults.provider ?? 'auto');
  const requestedMax =
    typeof discoveryRaw.maxSources === 'number' ? Math.round(discoveryRaw.maxSources) : maxSources;
  const timeframe = (
    typeof discoveryRaw.timeframe === 'string' && discoveryRaw.timeframe.trim() !== ''
      ? discoveryRaw.timeframe
      : typeof params.timeframe === 'string' && params.timeframe.trim() !== ''
        ? params.timeframe
        : (defaults.timeframe ?? '')
  ).trim();
  return {
    goal: text('goal'),
    market: text('market'),
    geography,
    timeframe,
    sources,
    discovery: {
      mode,
      provider: providerRaw,
      maxSources: Math.min(Math.max(requestedMax, 1), Math.min(maxSources, RESEARCH_MAX_SOURCES_CAP)),
      timeframe,
      includeDomains:
        stringList(discoveryRaw.includeDomains, 20).length > 0
          ? stringList(discoveryRaw.includeDomains, 20)
          : (defaults.includeDomains ?? []),
      excludeDomains:
        stringList(discoveryRaw.excludeDomains, 20).length > 0
          ? stringList(discoveryRaw.excludeDomains, 20)
          : (defaults.excludeDomains ?? []),
    },
  };
}

export interface ResearchPorts {
  fetcher: WebFetcher;
  model: ExtractionModel;
  /** Optional model-backed signal axes; absent, `ResearchPipeline` uses its deterministic baseline. */
  axisDeriver?: AxisDeriver;
  policy: Authorizer;
  now?: () => number;
  /**
   * When present, each ranked problem is admitted by the evidence rules and recorded as knowledge — a
   * `discovery` with its quotes and source URLs as evidence — so a later stage (a spec, a build) can cite
   * what research found rather than re-reading the event log. A finding with no fresh, resolvable citation
   * is refused and reported, never written. `MemoryGovernor` satisfies the port; `promote` and `contradict`
   * are used when present so a corroborated finding advances and a disagreement is kept rather than merged.
   */
  knowledge?: {
    observe(input: Observation): Promise<KnowledgeItem>;
    promote?(
      item: KnowledgeItem,
      target: 'project_knowledge',
      signals: PromotionSignals,
    ): Promise<KnowledgeItem>;
    contradict?(a: KnowledgeItem, b: KnowledgeItem, input: ReconcileInput): Promise<unknown>;
  };
  /** Where a drafted scope is raised for a human to approve; without it, no scope is ever approved. */
  approvals?: ApprovalHandoff;
  /**
   * Where an approved scope is recorded so a build can adopt it as its specification. Without it the
   * approval still stands, but no build stage can read the brief back.
   */
  scopes?: ScopeRecorder;
  /**
   * Where the frozen discovery record and the report are kept. Without it a run still works in one
   * process, but a redelivered `collect` cannot read back what `discover` found and no Sources tab has
   * anything to show — so the worker always wires it, and tests may use the in-memory store.
   */
  artifacts?: ArtifactStore;
  /** The transport the search providers reach their fixed endpoints through. Tests inject a fake. */
  searchTransport?: SearchTransport;
  /** Providers to use instead of building them from the config. Tests inject deterministic fakes. */
  searchProviders?: SearchProvider[];
}

/** How many ranked problems a research run records as knowledge. */
export const RESEARCH_FINDINGS_RECORDED = 10;

interface Session {
  params: ResearchParams;
  /** The frozen discovery record: what was searched for and what was chosen. */
  discovery: ResearchDiscoveryArtifact | null;
  sources: Source[];
  docs: RawDoc[] | null;
  failures: { url: string; reason: string }[];
  deduped: string[];
  records: ResearchRecord[] | null;
  extraction: { unsupported: number; malformed: number; truncated: number; failed: string[] };
  ranking: Ranking | null;
  /** Phase 2: the generated concepts and the one selected to seed the specification. */
  conceptResult: Phase2Result | null;
  selectedConcept: Concept | null;
  /** The search queries actually run, kept for the stage detail when a query plan is planned. */
  queries: { query: string; category: string; rationale: string }[];
  /** True once the report artifact has been written, so a retried `score` does not write twice. */
  reported: boolean;
}

/** The ranked problems and what backs each, computed once per run and shared by `score` and `specify`. */
interface Ranking {
  opportunities: Opportunity[];
  rubricVersion: string;
  grouping: string;
  gate: { evidenceComplete: boolean; unsourced: number };
  problemOf(opportunity: Opportunity): Problem | undefined;
  /** The opportunity's verified quotes, most confident first, each with the page it was read on. */
  evidenceOf(opportunity: Opportunity, max: number): { quote: string; url: string | null }[];
  urlsOf(opportunity: Opportunity): string[];
  /** The records the opportunity was built from, kept so admission can see their kind as well as their text. */
  recordsOf(opportunity: Opportunity): ResearchRecord[];
}

function sourceId(url: string): string {
  return `src-${createHash('sha256').update(url).digest('hex').slice(0, 12)}`;
}

/**
 * The architecture step between a drafted specification and the build that follows it.
 *
 * The pipeline is deterministic scaffolding — components, endpoints, tables and a security baseline for
 * named requirement ids — so this is a **plan, not a verification**. Its own gate is reported and never
 * credited as end-to-end proof: the brief that a human approves and a build adopts now carries the
 * architecture, so specification → architecture → build is one artifact chain with a traceable requirement
 * id per requirement.
 */
export function renderArchitectureSection(result: Phase4Result): string {
  const gate = Object.entries(result.gate) as [string, boolean][];
  const unmet = gate.filter(([, ok]) => ok !== true).map(([check]) => check);
  return [
    '## Architecture (deterministic scaffold — a plan, not a verification)',
    `Components: ${result.spec.components.map((component) => `${component.id} (${component.name})`).join(', ')}`,
    `Endpoints: ${result.spec.apis.map((api) => `${api.method} ${api.path}`).join(', ')}`,
    `Data tables: ${result.spec.tables.map((table) => table.name).join(', ')}`,
    gate.length === 0 || unmet.length === 0
      ? 'Architecture gate: every check passes over the scaffold. This is the generator’s own gate; it does not verify an implementation.'
      : `Architecture gate: NOT met (${unmet.join(', ')}). Reported, never credited as a pass.`,
  ].join('\n');
}

/** Requirement ids of the form `<product>:req-<n>`, so each maps to an architecture component. */
export function architectureRequirementIds(productId: string, count: number): string[] {
  return Array.from({ length: count }, (_value, index) => `${productId}:req-${String(index + 1)}`);
}

/** One requested source as a `Source`. Operator-supplied pages are trusted slightly more than found ones. */
function toSource(
  source: { url: string; category: SourceCategory },
  reliability: number,
): Source {
  return {
    id: sourceId(source.url),
    category: source.category,
    url: source.url,
    reliability,
  };
}

/**
 * The discovery record as the stage detail reads it: the queries, the providers that were tried, what
 * was included and why the rest was not, and the coverage.
 */
function describeDiscovery(artifact: ResearchDiscoveryArtifact): string[] {
  const excluded = artifact.candidates.filter((entry) => entry.status !== 'included');
  const reasons = new Map<string, number>();
  for (const entry of excluded) {
    const reason = entry.reason ?? entry.status;
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  }
  return [
    artifact.detail,
    `Mode: ${artifact.mode}${artifact.provider === null ? '' : ` · provider: ${artifact.provider}`}${artifact.rounds > 1 ? ` · ${String(artifact.rounds)} query rounds` : ''}`,
    ...(artifact.queries.length === 0
      ? []
      : [
          `${String(artifact.queries.length)} query(ies):`,
          ...artifact.queries.map((query) => `  • [${query.category}] ${query.query} — ${query.rationale}`),
        ]),
    ...artifact.attempts.map(
      (attempt) =>
        `${attempt.ok ? '✓' : '✗'} ${attempt.provider} — ${attempt.ok ? `${String(attempt.resultCount)} result(s)` : (attempt.error ?? 'failed')}`,
    ),
    `${String(artifact.sources.length)} source(s) included from ${String(artifact.candidates.length)} candidate(s).`,
    ...artifact.sources.map(
      (source) => `  + [${source.category}] ${source.url} (${source.provider}, "${source.query}")`,
    ),
    ...(excluded.length === 0
      ? []
      : [
          `${String(excluded.length)} candidate(s) not used: ${[...reasons.entries()]
            .map(([reason, count]) => `${String(count)} ${reason}`)
            .join('; ')}`,
        ]),
    `Coverage: ${String(artifact.coverage.covered.length)} of 8 categories (${artifact.coverage.covered.join(', ') || 'none'})` +
      (artifact.coverage.missing.length === 0
        ? ' — the coverage gate is met'
        : `; not covered: ${artifact.coverage.missing.join(', ')}`),
  ];
}

/** The four handlers, sharing one session per run (each recomputes what it needs if it has none). */
export function createResearchHandlers(
  config: ResearchWorkerConfig,
  ports: ResearchPorts,
): Record<
  (typeof RESEARCH_STAGES)[number] | typeof RESEARCH_CONCEPT_STAGE | typeof RESEARCH_SPEC_STAGE,
  StageHandler
> {
  const sessions = new Map<string, Session>();

  const authorize = (actor: string, action: string, resource: string): void => {
    const decision = ports.policy.authorize({
      actor,
      action,
      resource,
      context: { trustLabel: 'untrusted' },
    });
    if (decision.result !== 'allow') {
      throw new StageOutcome(
        'failed',
        `research: policy ${decision.result} for ${action} on ${resource} — ${decision.reason}`,
      );
    }
  };

  /**
   * Admits the top ranked problems against the evidence rules, then records only the admitted ones.
   *
   * A finding is a user's claim read on a page, not a verified fact, so it enters memory as evidence and
   * never as knowledge to rely on. But it must first survive admission: at least one citation that
   * resolves, and at least one that is fresh. Freshness is measured from the time this run read the page
   * (`basis: 'retrieved'`) because a fetched page rarely declares a publication date; the basis is
   * recorded so the weaker reading is never presented as a declared date. Corroboration is counted over
   * distinct hosts, so two pages on one host are one source. A finding with no admissible citation is
   * refused and named in the stage detail rather than written. A corroborated finding is promoted to
   * project knowledge through the governor when the port offers promotion; opposite-polarity findings on
   * one topic are recorded as dissent, both sides kept.
   *
   * Admission always runs, even with no knowledge port, so a run whose every finding is unsupported can
   * fail the gate instead of reporting a clean list. A failed write is reported and never fails the
   * research.
   */
  const recordFindings = async (
    context: StageContext,
    session: Session,
    ranked: readonly Opportunity[],
    detailOf: (opportunity: Opportunity) => {
      problem: Problem | undefined;
      quotes: string[];
      urls: string[];
    },
  ): Promise<{ detail: string | null; admitted: number }> => {
    const knowledge = ports.knowledge;
    const nowMs = (ports.now ?? Date.now)();
    const at = new Date(nowMs).toISOString();
    const projectId =
      typeof context.params.projectId === 'string' && context.params.projectId.trim() !== ''
        ? context.params.projectId.trim()
        : undefined;

    // A citation is built only from a page this run actually read. The source map is keyed by both the
    // stored URL and its canonical form, because discovery may hand back either.
    const docsByUrl = new Map<string, RawDoc>();
    for (const doc of session.docs ?? []) {
      docsByUrl.set(doc.url, doc);
      const canonical = canonicalizeUrl(doc.url);
      if (canonical !== null && !docsByUrl.has(canonical)) {
        docsByUrl.set(canonical, doc);
      }
    }
    const citationFor = (url: string): Citation | null => {
      const canonical = canonicalizeUrl(url);
      const doc = docsByUrl.get(url) ?? (canonical === null ? undefined : docsByUrl.get(canonical));
      if (doc === undefined) {
        return null;
      }
      return {
        sourceId: sourceId(url),
        url,
        publishedAt: new Date(doc.fetchedAt).toISOString(),
        basis: 'retrieved',
      };
    };

    let admittedCount = 0;
    let recorded = 0;
    let corroborated = 0;
    let singleSource = 0;
    let refused = 0;
    let promoted = 0;
    let dissents = 0;
    const failed: string[] = [];
    const refusalReasons: string[] = [];
    const admittedFindings: AdmittedFinding[] = [];
    const admittedItems: { finding: AdmittedFinding; item: KnowledgeItem }[] = [];

    for (const opportunity of ranked.slice(0, RESEARCH_FINDINGS_RECORDED)) {
      const { problem, quotes, urls } = detailOf(opportunity);
      const citations = urls
        .map(citationFor)
        .filter((citation): citation is Citation => citation !== null);
      const finding: Finding = {
        id: opportunity.id,
        statement:
          `${session.params.market}: users report "${opportunity.title}" ` +
          `(${String(problem?.frequency ?? 0)} mention(s), severity ${(problem?.severity ?? 0).toFixed(2)})`,
        topic: `research:${session.params.market}`,
        // A ranked problem is a complaint about the present state, so it refutes the premise that the
        // need is already met. A future extractor that records a support claim on the same topic makes
        // `reconcileDissent` below produce a dissent instead of silently picking a winner.
        polarity: 'refutes',
        citations,
      };
      const decision = admitFinding(finding, { now: nowMs });
      if (!decision.admitted || decision.finding === undefined) {
        refused += 1;
        refusalReasons.push(`${opportunity.title}: ${decision.reasons.join('; ')}`);
        continue;
      }
      admittedCount += 1;
      const admittedFinding = decision.finding;
      admittedFindings.push(admittedFinding);
      if (admittedFinding.validation === 'corroborated') {
        corroborated += 1;
      } else {
        singleSource += 1;
      }
      if (knowledge === undefined) {
        continue;
      }
      const first = urls[0];
      try {
        const item = await knowledge.observe({
          kind: 'discovery',
          statement: admittedFinding.statement,
          topic: admittedFinding.topic,
          scope: 'project',
          ...(projectId === undefined ? {} : { projectId }),
          provenance: {
            source: `research-run:${context.runId}`,
            date: at,
            verificationStatus: 'unverified',
            ...(first === undefined
              ? {}
              : { externalRef: { url: first, authority: new URL(first).hostname } }),
          },
          confidence: admittedFinding.validation === 'corroborated' ? 0.7 : 0.5,
          tags: [
            'research',
            'problem',
            `run:${context.runId}`,
            `admission:${admittedFinding.validation}`,
            `fresh-sources:${String(admittedFinding.freshSources)}`,
            `freshness:${admittedFinding.freshnessBasis}`,
          ],
          evidence: [
            ...quotes.map((quote) => ({
              kind: 'quote',
              summary: `“${quote}”`,
              provenance: null,
              trustLabel: 'untrusted' as const,
              observedAt: at,
            })),
            ...urls.map((url) => ({
              kind: 'source',
              summary: url,
              provenance: null,
              trustLabel: 'untrusted' as const,
              observedAt: at,
            })),
          ],
          lastingValueReason:
            'a ranked user problem with cited sources, for the specification that may follow',
          at,
        });
        recorded += 1;
        admittedItems.push({ finding: admittedFinding, item });
        if (
          knowledge.promote !== undefined &&
          projectId !== undefined &&
          admittedFinding.validation === 'corroborated'
        ) {
          try {
            await knowledge.promote(item, 'project_knowledge', {
              independentObservations: admittedFinding.freshSources,
              projects: [projectId],
              reproducible: true,
              authoritativeSupport: false,
              contradictedByAuthority: false,
            });
            promoted += 1;
          } catch (error) {
            failed.push(`promote failed — ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      } catch (error) {
        failed.push(error instanceof Error ? error.message : String(error));
      }
    }

    if (knowledge?.contradict !== undefined) {
      for (const dissent of reconcileDissent(admittedFindings, at)) {
        const a = admittedItems.find((entry) => entry.finding.id === dissent.a)?.item;
        const b = admittedItems.find((entry) => entry.finding.id === dissent.b)?.item;
        if (a === undefined || b === undefined) {
          continue;
        }
        try {
          await knowledge.contradict(a, b, {
            conditions: dissent.conditions,
            rationale: dissent.rationale,
            at: dissent.at,
            resolution: 'unresolved',
          });
          dissents += 1;
        } catch (error) {
          failed.push(`dissent not recorded — ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }

    if (knowledge === undefined) {
      return { detail: null, admitted: admittedCount };
    }
    const detail = [
      `Recorded ${String(recorded)} finding(s) in memory as unverified discoveries, each with its quotes and sources.`,
      `${String(admittedCount)} admitted by the evidence rules: ${String(corroborated)} corroborated across distinct hosts, ` +
        `${String(singleSource)} single-source (freshness basis: retrieved).`,
      ...(refused === 0
        ? []
        : [
            `${String(refused)} finding(s) refused: ${refusalReasons.slice(0, 3).join(' | ')}` +
              (refusalReasons.length > 3 ? `; and ${String(refusalReasons.length - 3)} more` : ''),
          ]),
      ...(promoted === 0 ? [] : [`${String(promoted)} promoted to project knowledge.`]),
      ...(dissents === 0 ? [] : [`${String(dissents)} dissent(s) recorded, both sides kept.`]),
      ...(failed.length === 0
        ? []
        : [`${String(failed.length)} could not be recorded: ${failed[0] ?? ''}`]),
    ].join(' ');
    return { detail, admitted: admittedCount };
  };

  const sessionFor = (context: StageContext): Session => {
    const existing = sessions.get(context.runId);
    if (existing !== undefined) {
      return existing;
    }
    const params = parseResearchParams(context.params, config.maxSources, {
      provider: config.provider,
      timeframe: config.timeframe,
      includeDomains: config.includeDomains,
      excludeDomains: config.excludeDomains,
    });
    const session: Session = {
      params,
      discovery: null,
      // A supplied-only run knows its sources before the first stage; an autonomous run learns them in
      // `discover`, so `scope` can only report that the search has not run yet.
      sources:
        params.discovery.mode === 'supplied' ? params.sources.map((source) => toSource(source, 0.8)) : [],
      docs: null,
      failures: [],
      deduped: [],
      records: null,
      extraction: { unsupported: 0, malformed: 0, truncated: 0, failed: [] },
      ranking: null,
      conceptResult: null,
      selectedConcept: null,
      queries: [],
      reported: false,
    };
    sessions.set(context.runId, session);
    return session;
  };

  const coverageOf = (sources: readonly Source[]): { covered: SourceCategory[]; missing: SourceCategory[] } => {
    const pipeline = new ResearchPipeline({ fetcher: ports.fetcher });
    const { coverage } = pipeline.enumerateSources([...sources]);
    return {
      covered: coverage.filter((entry) => entry.count > 0).map((entry) => entry.category),
      missing: coverage.filter((entry) => entry.count === 0).map((entry) => entry.category),
    };
  };

  /** The stored discovery record for this run, when it still describes this request. */
  const storedDiscovery = async (
    runId: string,
    params: ResearchParams,
  ): Promise<ResearchDiscoveryArtifact | null> => {
    const stored = await ports.artifacts?.latest(runId, 'research-discovery');
    if (stored === null || stored === undefined) {
      return null;
    }
    // A record made for another goal or market does not describe this run, so it is never resumed.
    return stored.goal === params.goal && stored.market === params.market ? stored : null;
  };

  const applyDiscovery = (session: Session, artifact: ResearchDiscoveryArtifact): void => {
    session.discovery = artifact;
    session.sources = artifact.sources.map((source) => ({
      id: source.id,
      category: source.category as SourceCategory,
      url: source.url,
      reliability: source.reliability,
    }));
    session.queries = artifact.queries.map((query) => ({ ...query }));
  };

  /** The supplied-only record: what the operator named, written in the same shape as a discovery. */
  const suppliedDiscovery = (session: Session): ResearchDiscoveryArtifact => {
    const sources: ResearchDiscoverySource[] = session.params.sources.map((source, index) => ({
      ...toSource(source, 0.8),
      query: 'operator-supplied',
      rank: index + 1,
      provider: 'operator',
    }));
    return {
      kind: 'research-discovery',
      v: 1,
      generatedAt: new Date((ports.now ?? Date.now)()).toISOString(),
      goal: session.params.goal,
      market: session.params.market,
      mode: 'supplied',
      provider: null,
      attempts: [],
      queries: [],
      candidates: [],
      sources,
      coverage: coverageOf(session.sources),
      rounds: 0,
      detail: `${String(sources.length)} source(s) supplied by the operator; no search was run.`,
    };
  };

  /** Write the frozen record once. A store that is absent costs the resume, not the run. */
  const freeze = async (runId: string, artifact: ResearchDiscoveryArtifact): Promise<void> => {
    try {
      await ports.artifacts?.append(runId, artifact);
    } catch (error) {
      throw new StageOutcome(
        'failed',
        `research: the discovery record could not be written, so the run cannot be resumed safely — ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  /**
   * Plan the queries, search, rank and freeze. This is the only place a search happens: `collect` reads
   * the frozen record, so a redelivered job fetches exactly what this run chose rather than searching a
   * second time and finding a different internet.
   */
  const discoverNow = async (
    context: StageContext,
    session: Session,
  ): Promise<ResearchDiscoveryArtifact> => {
    const params = session.params;
    const actor = `research:${context.runId}`;
    if (params.discovery.mode === 'supplied') {
      const artifact = suppliedDiscovery(session);
      await freeze(context.runId, artifact);
      applyDiscovery(session, artifact);
      return artifact;
    }
    const chain = searchProviderChain({
      provider: params.discovery.provider,
      apiKey: config.searchApiKey,
      allowFallback: config.allowSearchFallback,
      duckduckgoEnabled: config.duckduckgoEnabled,
    });
    const searchConfig = {
      provider: params.discovery.provider,
      apiKey: config.searchApiKey,
      allowFallback: config.allowSearchFallback,
      duckduckgoEnabled: config.duckduckgoEnabled,
    };
    if (chain.chain.length === 0) {
      throw new StageOutcome(
        'failed',
        `research: cannot find sources automatically — ${chain.problem ?? 'no search provider is configured'}. Configure a search provider in Settings → Research sources, or supply the sources yourself.`,
      );
    }
    // The provider's own hosts are the only thing `web_search` authorises; nothing else is
    // searched, and a provider that is not allowed fails the stage rather than being skipped.
    for (const provider of chain.chain) {
      authorize(actor, 'web_search', `web:${provider === 'duckduckgo' ? 'html.duckduckgo.com' : provider === 'brave' ? 'api.search.brave.com' : 'api.tavily.com'}`);
    }
    const providers =
      ports.searchProviders ??
      (ports.searchTransport === undefined
        ? (() => {
            throw new StageOutcome(
              'failed',
              'research: no search transport is configured on this worker, so the agent cannot search',
            );
          })()
        : buildSearchProviders(chain.chain, ports.searchTransport, searchConfig));

    const brief = {
      goal: params.goal,
      market: params.market,
      geography: params.geography,
      timeframe: params.discovery.timeframe,
    };
    const attempts: { provider: string; ok: boolean; error: string | null; resultCount: number }[] = [];
    const queries: { query: string; category: string; rationale: string }[] = [];
    const candidates: SearchCandidate[] = [];
    let provider: string | null = null;
    let rounds = 0;
    let missing: string[] = [];
    let detail = '';

    for (let round = 1; round <= config.maxRounds; round += 1) {
      const plan =
        round === 1
          ? await planQueries(brief, ports.model)
          : await planQueries({ ...brief, round, covered: coverageOf(session.sources).covered }, ports.model);
      const planned = plan.queries.slice(0, config.maxQueries);
      if (planned.length === 0) {
        break;
      }
      for (const query of planned) {
        queries.push({ query: query.query, category: query.category, rationale: query.rationale });
      }
      const searchQueries: SearchQuery[] = planned.map((query) => ({
        query: query.query,
        category: query.category,
        count: 10,
        ...(params.discovery.timeframe === '' ? {} : { timeframe: params.discovery.timeframe }),
        ...(params.discovery.includeDomains.length === 0
          ? {}
          : { includeDomains: params.discovery.includeDomains }),
        ...(params.discovery.excludeDomains.length === 0
          ? {}
          : { excludeDomains: params.discovery.excludeDomains }),
      }));
      // A later round talks to the provider that already answered: retrying one that failed would
      // spend the run's patience on a host that is refusing it.
      const active =
        provider === null ? providers : providers.filter((entry) => entry.name === provider);
      const result = await searchWithFallback(active.length === 0 ? providers : active, searchQueries);
      for (const attempt of result.attempts) {
        const existing = attempts.find((entry) => entry.provider === attempt.provider);
        if (existing === undefined) {
          attempts.push({ ...attempt });
        } else {
          existing.resultCount += attempt.resultCount;
          existing.ok = existing.ok || attempt.ok;
          existing.error = attempt.error ?? existing.error;
        }
      }
      candidates.push(...result.candidates);
      provider = provider ?? result.provider;
      rounds = round;
      if (plan.source === 'template') {
        detail = plan.detail;
      }
      if (provider === null) {
        break; // every provider failed; asking again in another round cannot help
      }
      // A gap round only runs when a category is still uncovered, so a run is never padded with queries.
      const seedSources = params.sources.map((source) => toSource(source, 0.8));
      const provisional = selectSources(candidates, {
        maxSources: params.discovery.maxSources,
        perHost: config.perHost,
        includeDomains: params.discovery.includeDomains,
        excludeDomains: params.discovery.excludeDomains,
      });
      missing = coverageOf([
        ...seedSources,
        ...provisional.included.map((entry) => toSource({ url: entry.url ?? '', category: entry.candidate.category }, 0.6)),
      ]).missing;
      if (missing.length === 0) {
        break;
      }
    }

    const seedSources = params.sources.map((source) => toSource(source, 0.8));
    const reservation =
      params.discovery.mode === 'mixed'
        ? Math.min(seedSources.length, params.discovery.maxSources)
        : 0;
    const selection = selectSources(candidates, {
      maxSources: Math.max(params.discovery.maxSources - reservation, 1),
      perHost: config.perHost,
      includeDomains: params.discovery.includeDomains,
      excludeDomains: params.discovery.excludeDomains,
    });
    const included = [...selection.included];
    const decisions: ResearchDiscoveryCandidate[] = [...selection.decisions].map((decision) => ({
      url: decision.url ?? decision.candidate.url,
      title: decision.candidate.title,
      host: decision.host ?? '',
      category: decision.candidate.category,
      rank: decision.candidate.rank,
      status: decision.status,
      reason: decision.reason,
      query: decision.candidate.query,
      provider: decision.candidate.provider,
    }));
    if (params.discovery.mode === 'mixed') {
      const already = new Set(included.map((entry) => entry.url));
      const seedDecisions: ResearchDiscoveryCandidate[] = [];
      for (const seed of seedSources) {
        const url = canonicalizeUrl(seed.url) ?? seed.url;
        if (already.has(url)) {
          seedDecisions.push({
            url,
            title: seed.url,
            host: new URL(seed.url).host,
            category: seed.category,
            rank: 0,
            status: 'duplicate',
            reason: 'the search found the same page',
            query: 'operator-supplied',
            provider: 'operator',
          });
          continue;
        }
        if (included.length >= params.discovery.maxSources) {
          seedDecisions.push({
            url,
            title: seed.url,
            host: new URL(seed.url).host,
            category: seed.category,
            rank: 0,
            status: 'excluded',
            reason: `over the ${String(params.discovery.maxSources)}-source cap for this run`,
            query: 'operator-supplied',
            provider: 'operator',
          });
          continue;
        }
        already.add(url);
        seedDecisions.push({
          url,
          title: seed.url,
          host: new URL(seed.url).host,
          category: seed.category,
          rank: 0,
          status: 'included',
          reason: null,
          query: 'operator-supplied',
          provider: 'operator',
        });
        included.unshift({
          candidate: {
            url,
            title: seed.url,
            snippet: '',
            provider: 'operator',
            query: 'operator-supplied',
            category: seed.category,
            rank: 0,
          },
          url,
          host: new URL(seed.url).host,
          status: 'included',
          reason: null,
        });
      }
      decisions.unshift(...seedDecisions);
    }

    const sources: ResearchDiscoverySource[] = included.map((entry, index) => ({
      ...toSource({ url: entry.url ?? '', category: entry.candidate.category }, entry.candidate.provider === 'operator' ? 0.8 : 0.6),
      query: entry.candidate.query,
      rank: entry.candidate.rank === 0 ? index + 1 : entry.candidate.rank,
      provider: entry.candidate.provider,
    }));
    const coverage = coverageOf(
      sources.map((source) => ({
        id: source.id,
        url: source.url,
        category: source.category as SourceCategory,
        reliability: source.reliability,
      })),
    );

    if (sources.length === 0) {
      const why = attempts
        .map((attempt) => `${attempt.provider}: ${attempt.ok ? 'no results' : (attempt.error ?? 'failed')}`)
        .join('; ');
      throw new StageOutcome(
        'failed',
        `research: the search found no source that could be fetched — ${why === '' ? 'no provider answered' : why}` +
          ` (${String(queries.length)} quer${queries.length === 1 ? 'y' : 'ies'}, ${String(decisions.filter((entry) => entry.status !== 'included').length)} candidate(s) rejected)`,
      );
    }

    const artifact: ResearchDiscoveryArtifact = {
      kind: 'research-discovery',
      v: 1,
      generatedAt: new Date((ports.now ?? Date.now)()).toISOString(),
      goal: params.goal,
      market: params.market,
      mode: params.discovery.mode,
      provider,
      attempts,
      queries,
      candidates: decisions,
      sources,
      coverage,
      rounds,
      detail:
        detail === ''
          ? `${String(sources.length)} source(s) from ${String(queries.length)} query(ies) via ${provider ?? 'no provider'}.`
          : detail,
    };
    await freeze(context.runId, artifact);
    applyDiscovery(session, artifact);
    return artifact;
  };

  /**
   * The frozen record, read — never searched for. A redelivered `collect` finds what `discover` wrote;
   * for an autonomous run whose record is missing, throwing is the only honest option: searching again
   * would fetch different pages than the ones the run reported.
   */
  const discoveryFor = async (
    context: StageContext,
    session: Session,
  ): Promise<ResearchDiscoveryArtifact> => {
    if (session.discovery !== null) {
      return session.discovery;
    }
    const stored = await storedDiscovery(context.runId, session.params);
    if (stored !== null) {
      applyDiscovery(session, stored);
      return stored;
    }
    if (session.params.discovery.mode === 'supplied') {
      const artifact = suppliedDiscovery(session);
      applyDiscovery(session, artifact);
      return artifact;
    }
    throw new StageOutcome(
      'failed',
      'research: the discovery record for this run is missing, so there is no frozen source list to fetch. ' +
        'The run is not searching again: re-run the research run so its search and its sources are recorded together.',
    );
  };

  const collect = async (context: StageContext, session: Session): Promise<RawDoc[]> => {
    if (session.docs !== null) {
      return session.docs;
    }
    // The list to fetch is read from the frozen record — never searched for here.
    await discoveryFor(context, session);
    const actor = `research:${context.runId}`;
    for (const source of session.sources) {
      authorize(actor, 'web_fetch', `web:${new URL(source.url).host}`);
    }
    // The pipeline keeps only *that* a source failed; the reason is the finding, so it is recorded here.
    const reasons = new Map<string, string>();
    const recording: WebFetcher = {
      fetch: async (url): Promise<WebFetchResult> => {
        const result = await ports.fetcher.fetch(url);
        if (!result.ok) {
          reasons.set(url, result.body.slice(0, 200) || `HTTP ${String(result.status)}`);
        } else if (result.body.trim() === '') {
          reasons.set(url, 'the page had no readable text');
          return { ...result, ok: false };
        }
        return result;
      },
    };
    const pipeline = new ResearchPipeline({
      fetcher: recording,
      retries: 1,
      ...(ports.now === undefined ? {} : { now: ports.now }),
    });
    const { docs, failures, deduped } = await pipeline.collect(session.sources);
    session.docs = docs;
    session.failures = failures.map((source) => ({
      url: source.url,
      reason: reasons.get(source.url) ?? 'unreadable',
    }));
    session.deduped = deduped.map((source) => source.url);
    return docs;
  };

  const normalize = async (context: StageContext, session: Session): Promise<ResearchRecord[]> => {
    if (session.records !== null) {
      return session.records;
    }
    const docs = await collect(context, session);
    const records: ResearchRecord[] = [];
    for (const doc of docs) {
      try {
        const outcome = await extractWithModel(doc, ports.model);
        records.push(...outcome.records);
        session.extraction.unsupported += outcome.unsupported;
        session.extraction.malformed += outcome.malformed;
        session.extraction.truncated += outcome.truncated ? 1 : 0;
      } catch (error) {
        session.extraction.failed.push(
          `${doc.url}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (docs.length > 0 && session.extraction.failed.length === docs.length) {
      // Nothing was learned from any page: that is a failed stage, not an empty market. Reporting it as
      // "no complaints found" would blame the sources for the extractor's failure.
      throw new StageOutcome(
        'failed',
        `research: extraction failed for every source — ${session.extraction.failed.join('; ')}`,
      );
    }
    session.records = records;
    return records;
  };

  const rank = async (context: StageContext, session: Session): Promise<Ranking> => {
    if (session.ranking !== null) {
      return session.ranking;
    }
    const records = await normalize(context, session);
    const docs = session.docs ?? [];
    const pipeline = new ResearchPipeline({
      fetcher: ports.fetcher,
      clusterThreshold: 0.5,
      ...(ports.axisDeriver === undefined ? {} : { axisDeriver: ports.axisDeriver }),
    });
    // Problems are grouped by the model, over verified records only; if that call fails, the
    // word-count clustering is the fallback, and the report says which one ranked the list.
    let problems: Problem[];
    let members: Record<string, ResearchRecord[]> = {};
    let grouping: string;
    try {
      const clustered = await clusterComplaints(records, ports.model);
      problems = clustered.problems;
      members = clustered.members;
      grouping =
        `Grouped by the model over verified complaints` +
        (clustered.rejectedMembers > 0
          ? `; ${String(clustered.rejectedMembers)} grouping reference(s) it returned named no complaint and were ignored`
          : '') +
        '.';
    } catch (error) {
      problems = pipeline.mineProblems(records);
      grouping = `Model grouping failed (${error instanceof Error ? error.message : String(error)}); fell back to word-count clustering, which can merge unrelated complaints.`;
    }
    const signals = await pipeline.scoreSignals(problems);
    const opportunities = pipeline.buildOpportunities(signals, problems);
    const gate = pipeline.gate(pipeline.packageEvidence(opportunities, docs));
    const urlOf = new Map(docs.map((doc) => [doc.id, doc.url]));
    const byProblem = new Map(problems.map((problem) => [problem.id, problem]));
    const recordsOf = (opportunity: Opportunity): ResearchRecord[] => {
      const problemId = opportunity.problemIds[0] ?? '';
      const own = members[problemId];
      if (own !== undefined) {
        return [...own].sort((a, b) => b.confidence - a.confidence);
      }
      const problem = byProblem.get(problemId);
      return records.filter(
        (record) => record.type === 'complaint' && record.text === problem?.summary,
      );
    };
    const ranking: Ranking = {
      opportunities,
      rubricVersion: signals[0]?.rubricVersion ?? '?',
      grouping,
      gate,
      problemOf: (opportunity) => byProblem.get(opportunity.problemIds[0] ?? ''),
      recordsOf,
      evidenceOf: (opportunity, max) =>
        recordsOf(opportunity)
          .filter((record) => record.quote !== undefined)
          .slice(0, max)
          .map((record) => ({
            quote: record.quote ?? '',
            url: urlOf.get(record.rawDocId) ?? null,
          })),
      urlsOf: (opportunity) => [
        ...new Set(
          opportunity.evidenceRefs.map((ref) => urlOf.get(ref)).filter((url) => url !== undefined),
        ),
      ],
    };
    session.ranking = ranking;
    return ranking;
  };

  /**
   * Phase 2 in the real chain: generate concepts from the ranked problems, hard-filter, score, stress and
   * rank them, and select the top one. The TAM is a deterministic estimate from the demand signal (the
   * opportunity's score), so it is reproducible and stated as an estimate rather than a measurement. The
   * concept's own gate is reported and never treated as verification.
   *
   * The selection is cached on the session, so `concept` and `specify` agree on one concept even when the
   * stages run in different orders or one is redelivered.
   */
  const selectConcept = async (
    context: StageContext,
    session: Session,
  ): Promise<{ result: Phase2Result; selected: Concept | null }> => {
    if (session.conceptResult !== null) {
      return { result: session.conceptResult, selected: session.selectedConcept };
    }
    const ranking = await rank(context, session);
    const pipeline = new ConceptPipeline((opportunity, index) =>
      Math.round((opportunity.score + 1) * 5_000_000) + index,
    );
    const result = await pipeline.run(ranking.opportunities);
    const byId = new Map(result.concepts.map((concept) => [concept.id, concept]));
    const rankedId =
      result.shortlist[0] ??
      [...result.scores].sort((a, b) => b.total - a.total)[0]?.conceptId ??
      undefined;
    const selected = rankedId === undefined ? null : (byId.get(rankedId) ?? null);
    session.conceptResult = result;
    session.selectedConcept = selected;
    return { result, selected };
  };

  /**
   * The run's outcome as the Sources tab reads it: per-source fetch outcomes with the exact reason,
   * the verified findings with their quotes and pages, the extraction counts and the gate.
   *
   * A fetch that failed is recorded as failed with its reason — never as "no complaints found" — so the
   * screen can show a total failure as a failure.
   */
  const writeReport = async (
    context: StageContext,
    session: Session,
    ranking: Ranking,
  ): Promise<string | null> => {
    if (session.reported || ports.artifacts === undefined) {
      return null;
    }
    const bySourceId = new Map<string, RawDoc>();
    for (const doc of session.docs ?? []) {
      bySourceId.set(doc.sourceId, doc);
    }
    const evidenceCount = new Map<string, number>();
    for (const record of session.records ?? []) {
      const doc = (session.docs ?? []).find((entry) => entry.id === record.rawDocId);
      if (doc !== undefined) {
        evidenceCount.set(doc.sourceId, (evidenceCount.get(doc.sourceId) ?? 0) + 1);
      }
    }
    const failureOf = new Map(session.failures.map((failure) => [failure.url, failure.reason]));
    const deduped = new Set(session.deduped);
    const outcomes: ResearchSourceOutcome[] = session.sources.map((source) => {
      const doc = bySourceId.get(source.id);
      const reason = failureOf.get(source.url);
      const outcome: ResearchSourceOutcome['outcome'] = deduped.has(source.url)
        ? 'duplicate'
        : reason !== undefined || doc === undefined
          ? 'failed'
          : 'read';
      return {
        id: source.id,
        url: source.url,
        category: source.category,
        outcome,
        reason:
          outcome === 'failed'
            ? (reason ?? 'the page was not read')
            : outcome === 'duplicate'
              ? 'the same content as another source'
              : null,
        characters: doc?.content.length ?? 0,
        evidence: evidenceCount.get(source.id) ?? 0,
        reliability: source.reliability,
      };
    });
    const report: ResearchReportArtifact = {
      kind: 'research-report',
      v: 1,
      generatedAt: new Date((ports.now ?? Date.now)()).toISOString(),
      goal: session.params.goal,
      market: session.params.market,
      sources: outcomes,
      findings: ranking.opportunities.slice(0, 10).map((opportunity) => {
        const problem = ranking.problemOf(opportunity);
        return {
          title: opportunity.title,
          score: opportunity.score,
          mentions: problem?.frequency ?? 0,
          severity: problem?.severity ?? 0,
          sources: ranking.urlsOf(opportunity),
          quotes: ranking.evidenceOf(opportunity, 2),
        };
      }),
      extraction: {
        records: (session.records ?? []).length,
        unsupported: session.extraction.unsupported,
        malformed: session.extraction.malformed,
        truncated: session.extraction.truncated,
        failed: [...session.extraction.failed],
      },
      gate: ranking.gate,
      coverage: coverageOf(session.sources),
      rubricVersion: ranking.rubricVersion,
      grouping: ranking.grouping,
    };
    try {
      await ports.artifacts.append(context.runId, report);
      session.reported = true;
      return null;
    } catch (error) {
      return `The research report could not be recorded for the Sources tab — ${error instanceof Error ? error.message : String(error)}`;
    }
  };

  return {
    scope: {
      run: async (context) => {
        const session = sessionFor(context);
        const pipeline = new ResearchPipeline({ fetcher: ports.fetcher });
        const plan = pipeline.definePlan({
          goal: session.params.goal,
          market: session.params.market,
          geography: session.params.geography,
          timeframe: session.params.timeframe,
          budgetUsd: 0,
        });
        const { coverage } = pipeline.enumerateSources(session.sources);
        const covered = coverage.filter((entry) => entry.count > 0).map((entry) => entry.category);
        const missing = coverage
          .filter((entry) => entry.count === 0)
          .map((entry) => entry.category);
        const mode = session.params.discovery.mode;
        const detail = [
          `Goal: ${plan.goal}`,
          `Market: ${session.params.market}${plan.geography.length > 0 ? ` (${plan.geography.join(', ')})` : ''}`,
          `Question: ${plan.questions.join(' ')}`,
          `Sources: ${mode === 'supplied' ? 'the list supplied for this run' : mode === 'mixed' ? 'the supplied seeds plus a search the agent runs itself' : 'found by the agent (it plans the queries and searches)'}`,
          ...(mode === 'supplied'
            ? [
                `${String(session.sources.length)} source(s) covering ${String(covered.length)} of 8 categories (${covered.join(', ')})`,
                ...(missing.length === 0
                  ? []
                  : [`Not covered: ${missing.join(', ')} — the coverage gate is not met`]),
              ]
            : ['Coverage is reported once `discover` has chosen the sources.']),
        ].join('\n');

        // Human-approved scope *before* collection. When an approval inbox is wired, the plan must be
        // approved before `discover`/`collect` run; a denial stops the run here, before any web request.
        if (ports.approvals !== undefined) {
          const raised = await ports.approvals.raise({
            runId: context.runId,
            stageId: 'scope',
            gateKey: RESEARCH_PLAN_GATE,
            operations: [`collect sources for "${session.params.market}" (research run ${context.runId})`],
            evidence: [detail],
          });
          if (raised.record.outcome === 'denied') {
            throw new StageOutcome(
              'failed',
              'The research scope was denied by an operator; no source was collected.',
            );
          }
          if (raised.record.outcome !== 'approved' && raised.record.outcome !== 'edited') {
            throw new StageOutcome(
              'unresolved',
              `The research scope was not approved (${raised.record.outcome}); no source was collected.`,
            );
          }
          return Promise.resolve({ detail: `${detail}\nScope approved by an operator before collection.` });
        }
        return Promise.resolve({
          detail: `${detail}\nScope NOT held for human approval: no approval inbox is configured.`,
        });
      },
    },
    discover: {
      run: async (context) => {
        const session = sessionFor(context);
        const already = await storedDiscovery(context.runId, session.params);
        if (already !== null) {
          // Idempotent: a redelivered `discover` reads the record instead of searching a second time.
          applyDiscovery(session, already);
          return {
            detail: [
              `The discovery for this run is already recorded (${already.provider ?? 'no provider'}), so nothing was searched again.`,
              ...describeDiscovery(already),
            ].join('\n'),
          };
        }
        const artifact = await discoverNow(context, session);
        return { detail: describeDiscovery(artifact).join('\n') };
      },
    },
    collect: {
      run: async (context) => {
        const session = sessionFor(context);
        const docs = await collect(context, session);
        if (docs.length === 0) {
          throw new StageOutcome(
            'failed',
            `research: no source could be read — ${session.failures.map((failure) => `${failure.url}: ${failure.reason}`).join('; ')}`,
          );
        }
        return {
          detail: [
            `Read ${String(docs.length)} of ${String(session.sources.length)} source(s).`,
            ...docs.map((doc) => `✓ ${doc.url} (${String(doc.content.length)} chars)`),
            ...session.failures.map((failure) => `✗ ${failure.url} — ${failure.reason}`),
            ...session.deduped.map((url) => `= ${url} — same content as another source`),
          ].join('\n'),
        };
      },
    },
    normalize: {
      run: async (context) => {
        const session = sessionFor(context);
        const records = await normalize(context, session);
        const byType = new Map<string, number>();
        for (const record of records) {
          byType.set(record.type, (byType.get(record.type) ?? 0) + 1);
        }
        const { unsupported, malformed, truncated, failed } = session.extraction;
        return {
          detail: [
            `${String(records.length)} evidence record(s), each backed by a verbatim quote: ` +
              ([...byType.entries()]
                .map(([type, count]) => `${type} ${String(count)}`)
                .join(', ') || 'none'),
            `${String(unsupported)} record(s) dropped because their quote was not in the page; ${String(malformed)} malformed.`,
            ...(truncated > 0
              ? [
                  `${String(truncated)} page(s) were longer than the extractor reads; their tail was not read.`,
                ]
              : []),
            ...failed.map((entry) => `✗ extraction failed — ${entry}`),
          ].join('\n'),
        };
      },
    },
    score: {
      run: async (context) => {
        const session = sessionFor(context);
        const ranking = await rank(context, session);
        const { opportunities, gate } = ranking;
        // The report is written even when nothing ranked: "the sources said nothing" and "every source
        // failed" are different outcomes, and the Sources tab has to be able to show either.
        const reportProblem = await writeReport(context, session, ranking);
        if (opportunities.length === 0) {
          return {
            detail: [
              'No recurring problem was found: the sources yielded no complaint records, so there is nothing to rank. ' +
                'Add sources where users describe their pain (reviews, forums, community threads).',
              ...(reportProblem === null ? [] : [reportProblem]),
            ].join('\n'),
          };
        }
        const findings = await recordFindings(context, session, opportunities, (opportunity) => ({
          problem: ranking.problemOf(opportunity),
          quotes: ranking.evidenceOf(opportunity, 2).map((item) => item.quote),
          urls: ranking.urlsOf(opportunity),
        }));
        if (findings.admitted === 0) {
          throw new StageOutcome(
            'failed',
            'research: no ranked problem passed the evidence rules — every finding lacked a fresh, resolvable citation. ' +
              'The list is not reported as sourced because nothing on it is.',
          );
        }
        const lines = opportunities.slice(0, 10).map((opportunity, index) => {
          const problem = ranking.problemOf(opportunity);
          const urls = ranking.urlsOf(opportunity);
          return [
            `${String(index + 1)}. ${opportunity.title}`,
            `   score ${opportunity.score.toFixed(2)} · ${String(problem?.frequency ?? 0)} mention(s) · severity ${(problem?.severity ?? 0).toFixed(2)}`,
            ...ranking.evidenceOf(opportunity, 2).map((item) => `   “${item.quote}”`),
            `   sources: ${urls.join(', ') || 'none'}`,
          ].join('\n');
        });
        return {
          detail: [
            `Ranked ${String(opportunities.length)} problem(s) by demand signal (rubric ${ranking.rubricVersion}). ${ranking.grouping}`,
            ...lines,
            gate.evidenceComplete
              ? 'Gate: every claim is backed by at least one source that was actually read.'
              : `Gate NOT met: ${String(gate.unsourced)} claim(s) have no source that was read.`,
            ...(findings.detail === null ? [] : [findings.detail]),
            ...(reportProblem === null ? [] : [reportProblem]),
          ].join('\n'),
        };
      },
    },
    [RESEARCH_CONCEPT_STAGE]: {
      run: async (context) => {
        const session = sessionFor(context);
        const { result, selected } = await selectConcept(context, session);
        const gate = Object.entries(result.gate)
          .map(([check, ok]) => `${check}=${String(ok)}`)
          .join(', ');
        return {
          detail: [
            `${String(result.counters.candidates)} candidate concept(s), ${String(result.counters.filtered)} filtered out, ${String(result.counters.scored)} scored.`,
            selected === null
              ? 'No concept survived the hard filters, so there is nothing to specify.'
              : `Selected concept: ${selected.title} — ${selected.valueProp} (TAM estimate $${selected.tamUsd.toLocaleString('en-US')}).`,
            `Concept gate: ${gate}. A deterministic scaffold's own gate; reported, not verification.`,
          ].join('\n'),
        };
      },
    },
    [RESEARCH_SPEC_STAGE]: {
      run: async (context) => {
        const session = sessionFor(context);
        const ranking = await rank(context, session);
        const top = ranking.opportunities[0];
        if (top === undefined) {
          throw new StageOutcome(
            'failed',
            'research: nothing to specify — the research ranked no problem',
          );
        }
        // The specification is seeded by the selected concept, so Concept is a real step in the chain
        // rather than a separate generator. If no concept survived, the top problem seeds it and the
        // brief says so.
        const { result: conceptResult, selected } = await selectConcept(context, session);
        const seedProblem = selected?.title ?? top.title;
        let drafted: Awaited<ReturnType<typeof draftSpecification>>;
        try {
          drafted = await draftSpecification(
            {
              goal: session.params.goal,
              market: session.params.market,
              problem: seedProblem,
              evidence: ranking.evidenceOf(top, 12),
            },
            ports.model,
          );
        } catch (error) {
          throw new StageOutcome(
            'failed',
            `research: the specification could not be drafted — ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        if (drafted.spec.requirements.length === 0) {
          throw new StageOutcome(
            'failed',
            `research: the drafted specification cited no quote the research verified (${String(drafted.dropped)} requirement(s) dropped), so there is nothing to approve`,
          );
        }
        // Specification → architecture: the approved brief now carries a deterministic architecture
        // scaffold over the drafted requirements, with one traceable requirement id per requirement. Its
        // gate is printed in the brief and is never treated as verification of an implementation.
        const productId =
          typeof context.params.projectId === 'string' && context.params.projectId.trim() !== ''
            ? context.params.projectId.trim()
            : 'product';
        const architecture = await new ArchitecturePipeline().run({
          productId,
          requirementIds: architectureRequirementIds(productId, drafted.spec.requirements.length),
        });
        const conceptSection =
          selected === null
            ? '## Concept\nNo concept survived the hard filters; the top problem seeds this brief.\n'
            : [
                '## Concept',
                `${selected.title} — ${selected.valueProp}`,
                `Why now: ${selected.whyNow}`,
                `Selected from ${String(conceptResult.counters.candidates)} candidate(s), ${String(conceptResult.counters.filtered)} filtered out, ${String(conceptResult.counters.scored)} scored (TAM estimate $${selected.tamUsd.toLocaleString('en-US')}).`,
                `Concept gate: ${Object.entries(conceptResult.gate).map(([check, ok]) => `${check}=${String(ok)}`).join(', ')}. Deterministic scaffold; reported, not verification.`,
              ].join('\n');
        const spec =
          `${conceptSection}\n\n${renderSpecification(drafted.spec, `research run ${context.runId}`)}\n\n` +
          renderArchitectureSection(architecture);
        const dropped =
          drafted.dropped === 0
            ? ''
            : `\n${String(drafted.dropped)} drafted requirement(s) cited no verified quote and were dropped.`;
        if (ports.approvals === undefined) {
          throw new StageOutcome(
            'unresolved',
            `No approval inbox is configured, so this scope is NOT approved and no build may start from it.${dropped}\n\n${spec}`,
          );
        }
        // The operation names exactly what approving does — adopt this brief as a build's scope — and
        // carries the brief's digest, so the approval covers this text and no other.
        const operation = adoptionOperation(drafted.spec.title, spec, context.runId);
        const raised = await ports.approvals.raise({
          runId: context.runId,
          stageId: RESEARCH_SPEC_STAGE,
          gateKey: RESEARCH_SCOPE_GATE,
          operations: [operation],
          evidence: [spec],
        });
        if (raised.record.outcome !== 'approved') {
          throw new StageOutcome(
            'failed',
            `The scope was not approved (${raised.record.outcome}); no build may start from it.${dropped}\n\n${spec}`,
          );
        }
        if (ports.scopes === undefined) {
          return {
            detail: `Scope approved by an operator, but this worker records no scopes, so no build can adopt it.${dropped}\n\n${spec}`,
          };
        }
        await ports.scopes.adopt({
          runId: context.runId,
          title: drafted.spec.title,
          brief: spec,
          operation,
        });
        // Record the machine-readable provenance chain: research run → ranked opportunities → selected
        // concept → requirement ids → architecture components, bound to the approved brief's digest. The
        // prose brief cannot be verified; this artifact can, and the build reads the same brief.
        const requirementIds = architectureRequirementIds(productId, drafted.spec.requirements.length);
        const handoff: ProductHandoffArtifact = {
          kind: 'product-handoff',
          v: ARTIFACT_VERSION,
          generatedAt: new Date((ports.now ?? Date.now)()).toISOString(),
          researchRunId: context.runId,
          productId,
          goal: session.params.goal,
          market: session.params.market,
          opportunityIds: ranking.opportunities.map((opportunity) => opportunity.id),
          concept:
            selected === null
              ? null
              : {
                  id: selected.id,
                  title: selected.title,
                  opportunityId: selected.opportunityId,
                  tamUsd: selected.tamUsd,
                },
          requirements: drafted.spec.requirements.map((requirement, index) => ({
            id: requirementIds[index] ?? `${productId}:req-${String(index + 1)}`,
            text: requirement.text,
            evidenceUrls: [
              ...new Set(
                requirement.evidence
                  .map((item) => item.url)
                  .filter((url): url is string => url !== null),
              ),
            ],
          })),
          architecture: {
            componentIds: architecture.spec.components.map((component) => component.id),
            requirementIds,
            gate: { ...architecture.gate },
          },
          briefDigest: briefDigest(spec),
          operation,
        };
        await ports.artifacts?.append(context.runId, handoff);
        return {
          detail: `Scope approved by an operator and adopted: a build may now use it as its specification.${dropped}\n\n${spec}`,
        };
      },
    },
  };
}
