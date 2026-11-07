import { lookup } from 'node:dns/promises';

import { assertSafeOutboundUrl, isPrivateHost } from '@buildasaas/model-gateway';

import { DuckDuckGoSearchProvider } from './duckduckgo.js';
import type { SourceCategory } from './types.js';
import { canonicalizeUrl, domainMatches, hostIn, hostOf } from './url.js';

/**
 * The search port: the one seam between "the agent needs to find sources" and "somebody performs a
 * search". Three providers implement it — DuckDuckGo result-page reading (no key), Brave Search and
 * Tavily (both keyed) — and the discovery stage only ever sees this interface, so a test can supply a
 * deterministic fake and the audit never touches the network.
 *
 * A candidate is **not** evidence. It carries the wording of a result only so the operator can see what
 * was ranked and why; nothing here is ever quoted. Only a page fetched by the source pipeline can
 * produce a quote, through the existing verbatim-quote check.
 */

export interface SearchQuery {
  query: string;
  category: SourceCategory;
  timeframe?: string;
  includeDomains?: string[];
  excludeDomains?: string[];
  count?: number;
}

export interface SearchCandidate {
  url: string;
  title: string;
  /** The result page's own wording. For ranking and display; never evidence. */
  snippet: string;
  provider: string;
  query: string;
  category: SourceCategory;
  rank: number;
  publishedAt?: string;
}

export interface SearchProvider {
  readonly name: string;
  search(query: SearchQuery): Promise<SearchCandidate[]>;
}

/** One provider's turn at a run's queries, kept so the artifact can say what was actually attempted. */
export interface SearchAttempt {
  provider: string;
  ok: boolean;
  error: string | null;
  resultCount: number;
}

export interface SearchRunResult {
  candidates: SearchCandidate[];
  attempts: SearchAttempt[];
  /** The provider that supplied the results, or `null` when none did. */
  provider: string | null;
}

export type SearchProviderName = 'duckduckgo' | 'brave' | 'tavily';
export type SearchProviderChoice = 'auto' | SearchProviderName | 'none';

/** The fixed endpoint each keyed provider is reached at; no base URL is ever taken from the UI. */
export const SEARCH_PROVIDER_HOSTS: Record<SearchProviderName, string> = {
  duckduckgo: 'duckduckgo.com',
  brave: 'api.search.brave.com',
  tavily: 'api.tavily.com',
};

/** Every host a `web_search` authorisation may cover, including DuckDuckGo's two result pages. */
export const SEARCH_PROVIDER_HOSTS_ALL: readonly string[] = [
  'duckduckgo.com',
  'html.duckduckgo.com',
  'lite.duckduckgo.com',
  'api.search.brave.com',
  'api.tavily.com',
];

export interface SearchConfig {
  provider: SearchProviderChoice;
  /** The optional keyed-provider key. DuckDuckGo needs none, and is never sent one. */
  apiKey?: string | null;
  /** A configured fallback to DuckDuckGo when a keyed provider fails. Recorded, never silent. */
  allowFallback: boolean;
  /** DuckDuckGo result-page reading can be switched off in Settings. */
  duckduckgoEnabled?: boolean;
}

export interface SearchChain {
  /** The providers to try, in order. Empty when nothing is configured. */
  chain: SearchProviderName[];
  /** Why there is no chain, when there is none. */
  problem: string | null;
}

/**
 * Which providers a run may try, in order.
 *
 * `auto` resolves to DuckDuckGo: there is one write-only search key slot, so a stored key has no
 * provider attached to it, and sending that key to a different search service would leak it. `auto`
 * therefore never guesses — an operator who wants Brave or Tavily selects it, and the key is used only
 * for the service it was entered for. With no keyed provider selected and DuckDuckGo switched off,
 * there is no route and the problem says exactly that.
 */
export function searchProviderChain(config: SearchConfig): SearchChain {
  const duckduckgoEnabled = config.duckduckgoEnabled !== false;
  const key = (config.apiKey ?? '').trim();
  if (config.provider === 'none') {
    return { chain: [], problem: 'web search is switched off in Settings → Research sources' };
  }
  if (config.provider === 'auto' || config.provider === 'duckduckgo') {
    return duckduckgoEnabled
      ? { chain: ['duckduckgo'], problem: null }
      : {
          chain: [],
          problem:
            'DuckDuckGo search is switched off and no keyed search provider is selected, so the agent cannot find sources',
        };
  }
  const keyed: SearchProviderName = config.provider;
  const fallback = config.allowFallback && duckduckgoEnabled ? (['duckduckgo'] as const) : [];
  if (key === '') {
    return fallback.length > 0
      ? { chain: [...fallback], problem: null }
      : {
          chain: [],
          problem: `a ${keyed === 'brave' ? 'Brave' : 'Tavily'} search API key is required, and DuckDuckGo fallback is off`,
        };
  }
  return { chain: [keyed, ...fallback], problem: null };
}

export type SearchResponse = {
  ok: boolean;
  status: number;
  contentType: string;
  body: string;
};

export interface SearchRequestInit {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
}

/** The transport the providers reach the fixed endpoints through. Injected so tests stay offline. */
export interface SearchTransport {
  request(url: string, init?: SearchRequestInit): Promise<SearchResponse>;
}

export interface HttpSearchTransportOptions {
  /** The only hosts this transport may reach. */
  allowedHosts: readonly string[];
  timeoutMs?: number;
  maxBytes?: number;
  fetchImpl?: typeof fetch;
  resolve?: (host: string) => Promise<string[]>;
}

const SEARCH_MAX_BYTES = 2_000_000;
const SEARCH_TIMEOUT_MS = 20_000;

/**
 * A guarded HTTP transport for search only.
 *
 * It reuses the outbound guard the model gateway uses (`assertSafeOutboundUrl`, with the provider hosts
 * allowlisted), refuses a name that resolves to a private address, does not follow redirects at all
 * (a search endpoint has no reason to send one, and following one would leave the allowlist), bounds
 * the body and the time, and turns every failure into a reason rather than a throw.
 */
export class HttpSearchTransport implements SearchTransport {
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly fetchImpl: typeof fetch;
  private readonly resolve: (host: string) => Promise<string[]>;

  constructor(private readonly options: HttpSearchTransportOptions) {
    this.timeoutMs = options.timeoutMs ?? SEARCH_TIMEOUT_MS;
    this.maxBytes = options.maxBytes ?? SEARCH_MAX_BYTES;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.resolve = options.resolve ?? (async (host) => (await lookup(host, { all: true })).map((entry) => entry.address));
  }

  async request(url: string, init: SearchRequestInit = {}): Promise<SearchResponse> {
    let safe: URL;
    try {
      safe = assertSafeOutboundUrl(url, { allowedHosts: [...this.options.allowedHosts] });
      await this.assertPublicResolution(safe.hostname);
    } catch (error) {
      return refused(error instanceof Error ? error.message : String(error));
    }
    let response: Response;
    try {
      response = await this.fetchImpl(safe, {
        method: init.method ?? 'GET',
        redirect: 'error',
        headers: init.headers ?? {},
        ...(init.body === undefined ? {} : { body: init.body }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      return refused(`search request failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    const body = await this.readBounded(response);
    return { ok: response.ok, status: response.status, contentType, body };
  }

  private async assertPublicResolution(hostname: string): Promise<void> {
    const host = hostname.replace(/^\[|\]$/g, '');
    const addresses = await this.resolve(host).catch(() => [] as string[]);
    const internal = addresses.find((address) => isPrivateHost(address));
    if (internal !== undefined) {
      throw new Error(`outbound request blocked: '${host}' resolves to a private address (${internal})`);
    }
  }

  private async readBounded(response: Response): Promise<string> {
    if (response.body === null) {
      return '';
    }
    const text = await response.text();
    return text.length > this.maxBytes
      ? `${text.slice(0, this.maxBytes)}\n[truncated at ${String(this.maxBytes)} characters]`
      : text;
  }
}

function refused(reason: string): SearchResponse {
  return { ok: false, status: 0, contentType: '', body: reason };
}

/**
 * Brave Search API. Fixed endpoint, subscription token in a header (never in the URL), `freshness` from
 * the run's timeframe. `web.results[]` is read; nothing else the API returns is used.
 */
export class BraveSearchProvider implements SearchProvider {
  readonly name = 'brave';
  static readonly ENDPOINT = 'https://api.search.brave.com/res/v1/web/search';

  constructor(
    private readonly transport: SearchTransport,
    private readonly apiKey: string,
  ) {}

  async search(query: SearchQuery): Promise<SearchCandidate[]> {
    const url = new URL(BraveSearchProvider.ENDPOINT);
    url.searchParams.set('q', query.query);
    url.searchParams.set('count', String(Math.min(Math.max(query.count ?? 10, 1), 20)));
    const freshness = braveFreshness(query.timeframe);
    if (freshness !== null) {
      url.searchParams.set('freshness', freshness);
    }
    const response = await this.transport.request(url.toString(), {
      headers: {
        accept: 'application/json',
        'accept-encoding': 'gzip',
        'x-subscription-token': this.apiKey,
      },
    });
    if (!response.ok) {
      throw new Error(
        response.status === 401 || response.status === 403
          ? 'Brave Search rejected the API key'
          : `Brave Search failed (HTTP ${String(response.status)})`,
      );
    }
    const parsed = parseJson(response.body);
    if (parsed === null) {
      throw new Error('Brave Search returned a body that is not JSON');
    }
    const results = (parsed.web as { results?: unknown } | undefined)?.results;
    if (!Array.isArray(results)) {
      return [];
    }
    const candidates: SearchCandidate[] = [];
    for (const [index, raw] of results.entries()) {
      const entry = (raw ?? {}) as { url?: unknown; title?: unknown; description?: unknown; age?: unknown };
      if (typeof entry.url !== 'string' || typeof entry.title !== 'string') {
        continue;
      }
      candidates.push({
        url: entry.url,
        title: entry.title,
        snippet: typeof entry.description === 'string' ? entry.description : '',
        provider: 'brave',
        query: query.query,
        category: query.category,
        rank: index + 1,
        ...(typeof entry.age === 'string' ? { publishedAt: entry.age } : {}),
      });
    }
    return candidates;
  }
}

/** Tavily. Fixed endpoint, bearer token in a header, `days` from the timeframe, `results[]` read. */
export class TavilySearchProvider implements SearchProvider {
  readonly name = 'tavily';
  static readonly ENDPOINT = 'https://api.tavily.com/search';

  constructor(
    private readonly transport: SearchTransport,
    private readonly apiKey: string,
  ) {}

  async search(query: SearchQuery): Promise<SearchCandidate[]> {
    const body: Record<string, unknown> = {
      query: query.query,
      max_results: Math.min(Math.max(query.count ?? 10, 1), 20),
      search_depth: 'basic',
    };
    const days = tavilyDays(query.timeframe);
    if (days !== null) {
      body.days = days;
    }
    if (query.includeDomains !== undefined && query.includeDomains.length > 0) {
      body.include_domains = query.includeDomains;
    }
    if (query.excludeDomains !== undefined && query.excludeDomains.length > 0) {
      body.exclude_domains = query.excludeDomains;
    }
    const response = await this.transport.request(TavilySearchProvider.ENDPOINT, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(
        response.status === 401 || response.status === 403
          ? 'Tavily rejected the API key'
          : `Tavily failed (HTTP ${String(response.status)})`,
      );
    }
    const parsed = parseJson(response.body);
    if (parsed === null) {
      throw new Error('Tavily returned a body that is not JSON');
    }
    const results = parsed.results;
    if (!Array.isArray(results)) {
      return [];
    }
    const candidates: SearchCandidate[] = [];
    for (const [index, raw] of results.entries()) {
      const entry = (raw ?? {}) as { url?: unknown; title?: unknown; content?: unknown };
      if (typeof entry.url !== 'string' || typeof entry.title !== 'string') {
        continue;
      }
      candidates.push({
        url: entry.url,
        title: entry.title,
        snippet: typeof entry.content === 'string' ? entry.content : '',
        provider: 'tavily',
        query: query.query,
        category: query.category,
        rank: index + 1,
      });
    }
    return candidates;
  }
}

function parseJson(body: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(body);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Brave's freshness window: past day, past week, past month (up to a quarter), past year. */
export function braveFreshness(timeframe: string | undefined): 'pd' | 'pw' | 'pm' | 'py' | null {
  const days = timeframeDays(timeframe);
  if (days === null) {
    return null;
  }
  if (days <= 1) return 'pd';
  if (days <= 7) return 'pw';
  if (days <= 92) return 'pm';
  return 'py';
}

/** Tavily's `days` window. */
export function tavilyDays(timeframe: string | undefined): number | null {
  return timeframeDays(timeframe);
}

/** `30d`, `12w`, `1y`, `6 months` → a number of days; `null` when it is not one of those forms. */
export function timeframeDays(timeframe: string | undefined): number | null {
  const raw = (timeframe ?? '').trim().toLowerCase();
  const match = /^(\d+)\s*(d|day|days|w|week|weeks|mo|month|months|y|year|years)$/.exec(raw);
  if (match === null) {
    return null;
  }
  const amount = Number(match[1]);
  const unit = (match[2] ?? '').charAt(0);
  const per = unit === 'w' ? 7 : unit === 'm' ? 30 : unit === 'y' ? 365 : 1;
  const days = amount * per;
  return Number.isFinite(days) && days > 0 ? days : null;
}

/** Build the providers a chain names. A keyed provider without its key is never built. */
export function buildSearchProviders(
  chain: readonly SearchProviderName[],
  transport: SearchTransport,
  config: SearchConfig,
): SearchProvider[] {
  const key = (config.apiKey ?? '').trim();
  const providers: SearchProvider[] = [];
  for (const name of chain) {
    if (name === 'duckduckgo') {
      providers.push(new DuckDuckGoSearchProvider({ transport }));
    } else if (name === 'brave' && key !== '') {
      providers.push(new BraveSearchProvider(transport, key));
    } else if (name === 'tavily' && key !== '') {
      providers.push(new TavilySearchProvider(transport, key));
    }
  }
  return providers;
}

/**
 * Run every query through the providers in order, stopping at the first provider that returns anything.
 * Every provider tried is recorded, with its error when it failed: a fallback that happened is never
 * silent, and a provider that failed is visible beside the one that answered.
 */
export async function searchWithFallback(
  providers: readonly SearchProvider[],
  queries: readonly SearchQuery[],
): Promise<SearchRunResult> {
  const attempts: SearchAttempt[] = [];
  for (const provider of providers) {
    const candidates: SearchCandidate[] = [];
    let error: string | null = null;
    for (const query of queries) {
      try {
        candidates.push(...(await provider.search(query)));
      } catch (caught) {
        error = caught instanceof Error ? caught.message : String(caught);
        break;
      }
    }
    attempts.push({ provider: provider.name, ok: error === null, error, resultCount: candidates.length });
    if (candidates.length > 0) {
      return { candidates, attempts, provider: provider.name };
    }
  }
  return { candidates: [], attempts, provider: null };
}

export interface CandidateDecision {
  candidate: SearchCandidate;
  /** The canonical URL, or `null` when the result could not be fetched at all. */
  url: string | null;
  host: string | null;
  status: 'included' | 'excluded' | 'duplicate';
  reason: string | null;
}

export interface SelectOptions {
  maxSources: number;
  perHost: number;
  includeDomains?: readonly string[];
  excludeDomains?: readonly string[];
}

export interface SelectionResult {
  decisions: CandidateDecision[];
  included: CandidateDecision[];
}

/**
 * Turn raw results into the run's sources. Every input candidate gets a decision — included, excluded
 * with the reason, or a duplicate of one already seen — because "we dropped it" and "we never saw it"
 * are different facts and the Sources tab shows both.
 *
 * Ranking prefers a category nothing covers yet, then the provider's own rank, so eight categories are
 * covered before a single category is stacked. The per-host cap keeps one site from becoming the market,
 * and the source cap is the same number the worker and the form enforce.
 */
export function selectSources(
  candidates: readonly SearchCandidate[],
  options: SelectOptions,
): SelectionResult {
  const include = options.includeDomains ?? [];
  const exclude = options.excludeDomains ?? [];
  const seen = new Set<string>();
  // One decision per input candidate, in the order they were found: a caller that re-sends the same
  // object (one provider's array reused across queries) still gets one decision per result.
  const decisions: CandidateDecision[] = [];
  const eligible: { decision: CandidateDecision; url: string; host: string }[] = [];

  for (const candidate of candidates) {
    const url = canonicalizeUrl(candidate.url);
    if (url === null) {
      decisions.push({
        candidate,
        url: null,
        host: null,
        status: 'excluded',
        reason: 'not a fetchable https url, or it points at a private address',
      });
      continue;
    }
    const host = hostOf(url) ?? '';
    if (seen.has(url)) {
      decisions.push({
        candidate,
        url,
        host,
        status: 'duplicate',
        reason: 'the same page was already found by another query',
      });
      continue;
    }
    seen.add(url);
    if (exclude.length > 0 && hostIn(host, exclude)) {
      decisions.push({
        candidate,
        url,
        host,
        status: 'excluded',
        reason: `its domain is excluded (${host})`,
      });
      continue;
    }
    if (include.length > 0 && !hostIn(host, include)) {
      decisions.push({
        candidate,
        url,
        host,
        status: 'excluded',
        reason: `its domain is not on the include list (${host})`,
      });
      continue;
    }
    const decision: CandidateDecision = { candidate, url, host, status: 'excluded', reason: null };
    decisions.push(decision);
    eligible.push({ decision, url, host });
  }

  const order = [...eligible].sort((left, right) => {
    if (left.decision.candidate.rank !== right.decision.candidate.rank) {
      return left.decision.candidate.rank - right.decision.candidate.rank;
    }
    return left.url < right.url ? -1 : left.url > right.url ? 1 : 0;
  });
  const perHost = new Map<string, number>();
  const covered = new Set<SourceCategory>();
  const included: CandidateDecision[] = [];

  const consider = (entry: (typeof order)[number]): void => {
    const decision = entry.decision;
    if (decision.status !== 'excluded' || decision.reason !== null) {
      return; // already decided (a duplicate, or a filter), or already included
    }
    const used = perHost.get(entry.host) ?? 0;
    if (used >= options.perHost) {
      decision.reason = `at most ${String(options.perHost)} sources per host (${entry.host})`;
      return;
    }
    if (included.length >= options.maxSources) {
      decision.reason = `over the ${String(options.maxSources)}-source cap for this run`;
      return;
    }
    perHost.set(entry.host, used + 1);
    covered.add(decision.candidate.category);
    decision.status = 'included';
    decision.reason = null;
    included.push(decision);
  };

  // First pass: a category nothing covers yet. Second pass: fill the remaining places by rank.
  for (const entry of order) {
    if (!covered.has(entry.decision.candidate.category)) {
      consider(entry);
    }
  }
  for (const entry of order) {
    consider(entry);
  }
  return { decisions, included };
}

/** True when the host is a search provider's own host (its result pages are never sources). */
export function isSearchProviderHost(host: string): boolean {
  return SEARCH_PROVIDER_HOSTS_ALL.some((known) => domainMatches(host, known));
}
