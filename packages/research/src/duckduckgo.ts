import { load } from 'cheerio';

import type { SearchCandidate, SearchProvider, SearchQuery, SearchTransport } from './search.js';
import { canonicalizeUrl, decodeEntities, unwrapDuckDuckGoUrl } from './url.js';

/**
 * DuckDuckGo as a first-class, keyless search provider: it reads the two result pages DuckDuckGo serves
 * for browsers without JavaScript (`html.duckduckgo.com/html/` and `lite.duckduckgo.com/lite/`) and
 * parses the result links and snippets out of that HTML.
 *
 * The boundaries this file keeps, because they are the difference between a fallback and a scraper that
 * gets the operator blocked:
 *
 * - **Fixed endpoints.** No base URL comes from the renderer, so the request cannot be aimed elsewhere.
 * - **Search-result pages only.** A source page is still read by the guarded, robots-honouring source
 *   pipeline; nothing here fetches a result's target.
 * - **Snippets are never evidence.** What is parsed here only ranks and filters candidates. The wording
 *   is carried for display and for deduplication, never into a quote.
 * - **Serialised and paced.** Queries run one at a time with a minimum interval, so the run is a reader,
 *   not a burst.
 * - **It fails closed and says so.** A bot challenge, a rate limit or markup this parser does not
 *   recognise is an error with a reason. It is not retried aggressively, no CAPTCHA is solved, no proxy
 *   is rotated and no block is evaded. A configured keyed provider can then be used instead, and the
 *   fallback is recorded by the caller.
 */

/** The fixed result-page endpoints. Both are DuckDuckGo's own no-script result pages. */
export const DUCKDUCKGO_ENDPOINTS = {
  html: 'https://html.duckduckgo.com/html/',
  lite: 'https://lite.duckduckgo.com/lite/',
} as const;

export type DuckDuckGoEndpoint = keyof typeof DUCKDUCKGO_ENDPOINTS;

/**
 * An honest client identification: it says who is reading, and it does not pretend to be a browser that
 * executes JavaScript. The `Mozilla/5.0 (compatible; …)` form is what the no-script pages expect.
 */
export const DUCKDUCKGO_USER_AGENT =
  'Mozilla/5.0 (compatible; BuildASaaS-Research/0.1; +https://duckduckgo.com/; search-result reader)';

/** How the run is described on the wire; a page that asks for JavaScript gets this, not a browser. */
const DUCKDUCKGO_HEADERS: Record<string, string> = {
  'user-agent': DUCKDUCKGO_USER_AGENT,
  accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
  'accept-language': 'en;q=0.9',
};

/** The minimum gap between two DuckDuckGo requests, so a run never bursts the result pages. */
export const DUCKDUCKGO_MIN_INTERVAL_MS = 1_500;

export interface ParsedResult {
  url: string;
  title: string;
  snippet: string;
}

export interface DuckDuckGoParse {
  /** `results`: rows were found; `empty`: the page says there is nothing; `challenge`/`unknown`: fail. */
  page: 'results' | 'empty' | 'challenge' | 'unknown';
  results: ParsedResult[];
}

const CHALLENGE_MARKERS = [
  'unusual traffic',
  'anomaly',
  'bots use duckduckgo',
  'challenge-form',
  'captcha',
  'please complete the following challenge',
];

/**
 * One DuckDuckGo result page read as links and snippets. The primary selectors are the ones the two
 * no-script pages use today; when markup has drifted, any anchor carrying a `uddg` redirect is read
 * instead, and when even that finds nothing the page is reported rather than guessed at.
 */
export function parseDuckDuckGoResults(html: string): DuckDuckGoParse {
  if (html.trim() === '') {
    return { page: 'unknown', results: [] };
  }
  const $ = load(html);
  const lower = $.root().text().toLowerCase();
  if (
    $('form#challenge-form, .anomaly-modal, #challenge').length > 0 ||
    CHALLENGE_MARKERS.some((marker) => lower.includes(marker))
  ) {
    return { page: 'challenge', results: [] };
  }
  const results: ParsedResult[] = [];
  const seen = new Set<string>();
  const collect = (selector: string): void => {
    $(selector).each((_index, element) => {
      const anchor = $(element);
      const href = anchor.attr('href') ?? '';
      const target = canonicalizeUrl(unwrapDuckDuckGoUrl(decodeEntities(href)));
      const title = anchor.text().replace(/\s+/g, ' ').trim();
      if (target === null || seen.has(target) || title === '') {
        return;
      }
      seen.add(target);
      const row = anchor.closest('.result, .results_links, tr, li');
      const own = row.find('.result__snippet, .result-snippet').first();
      // The lite page puts the snippet in the row *after* the link.
      const snippetText = own.length > 0 ? own.text() : (row.next().text() ?? '');
      results.push({
        url: target,
        title,
        snippet: decodeEntities(snippetText).replace(/\s+/g, ' ').trim().slice(0, 400),
      });
    });
  };
  collect('a.result__a, a.result-link');
  if (results.length === 0) {
    // Markup drift: the redirect parameter is the one part of a result link that has not changed.
    collect('a[href*="uddg="]');
  }
  if (results.length > 0) {
    return { page: 'results', results };
  }
  if ($('.no-results, .result--no-result').length > 0 || /no results/i.test(lower)) {
    return { page: 'empty', results: [] };
  }
  return { page: 'unknown', results: [] };
}

/** The `df` recency value DuckDuckGo understands, from a request's timeframe (`30d`, `1y`, …). */
export function duckDuckGoTimeframe(timeframe: string | undefined): string | null {
  const raw = (timeframe ?? '').trim().toLowerCase();
  if (raw === '') {
    return null;
  }
  const match = /^(\d+)\s*(d|day|days|w|week|weeks|m|mo|month|months|y|year|years)$/.exec(raw);
  if (match === null) {
    return /^(d|w|m|y)$/.test(raw) ? raw : null;
  }
  const unit = (match[2] ?? '').charAt(0);
  return unit === 'd' || unit === 'w' || unit === 'm' || unit === 'y' ? unit : null;
}

export interface DuckDuckGoOptions {
  transport: SearchTransport;
  /** Injected in tests: the pacing clock and sleep. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  minIntervalMs?: number;
}

function queryUrl(endpoint: DuckDuckGoEndpoint, query: SearchQuery): string {
  const url = new URL(DUCKDUCKGO_ENDPOINTS[endpoint]);
  url.searchParams.set('q', query.query);
  const timeframe = duckDuckGoTimeframe(query.timeframe);
  if (timeframe !== null) {
    url.searchParams.set('df', timeframe);
  }
  if (query.includeDomains !== undefined && query.includeDomains.length > 0) {
    // DuckDuckGo has no domain parameter on the no-script pages; `site:` is its documented filter.
    url.searchParams.set('q', `site:${query.includeDomains[0] ?? ''} ${query.query}`.trim());
  }
  return url.toString();
}

/**
 * The provider. Every query is serialised behind the previous one and paced, and a page that is a
 * challenge, a rate limit or unrecognisable markup is a named error — never an empty result that would
 * read as "the market has nothing to say".
 */
export class DuckDuckGoSearchProvider implements SearchProvider {
  readonly name = 'duckduckgo';
  private queue: Promise<unknown> = Promise.resolve();
  private lastRequestAt = 0;
  private requested = false;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly minIntervalMs: number;

  constructor(private readonly options: DuckDuckGoOptions) {
    this.now = options.now ?? ((): number => Date.now());
    this.sleep =
      options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
    this.minIntervalMs = options.minIntervalMs ?? DUCKDUCKGO_MIN_INTERVAL_MS;
  }

  search(query: SearchQuery): Promise<SearchCandidate[]> {
    const run = this.queue.then(() => this.searchOne(query));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async searchOne(query: SearchQuery): Promise<SearchCandidate[]> {
    const html = await this.fetchPage(query, 'html');
    const parsed = parseDuckDuckGoResults(html);
    if (parsed.page === 'results') {
      return toCandidates(parsed.results, query);
    }
    if (parsed.page === 'empty') {
      return [];
    }
    if (parsed.page === 'challenge') {
      throw new Error(
        'DuckDuckGo returned a bot challenge instead of results; the run will not attempt to solve it',
      );
    }
    // Markup this parser does not know on the primary endpoint: one paced read of the other page.
    const lite = parseDuckDuckGoResults(await this.fetchPage(query, 'lite'));
    if (lite.page === 'results') {
      return toCandidates(lite.results, query);
    }
    if (lite.page === 'empty') {
      return [];
    }
    throw new Error(
      lite.page === 'challenge'
        ? 'DuckDuckGo returned a bot challenge instead of results; the run will not attempt to solve it'
        : 'the DuckDuckGo result page markup could not be read (no result links found)',
    );
  }

  private async fetchPage(query: SearchQuery, endpoint: DuckDuckGoEndpoint): Promise<string> {
    await this.pace();
    const response = await this.options.transport.request(queryUrl(endpoint, query), {
      method: 'GET',
      headers: DUCKDUCKGO_HEADERS,
    });
    if (response.status === 429) {
      throw new Error('DuckDuckGo rate-limited the request (HTTP 429); backing off instead of retrying');
    }
    if (response.status >= 500) {
      throw new Error(`DuckDuckGo is unavailable (HTTP ${String(response.status)})`);
    }
    if (!response.ok) {
      throw new Error(
        `DuckDuckGo refused the request (HTTP ${String(response.status)}): ${response.body.slice(0, 120)}`,
      );
    }
    return response.body;
  }

  private async pace(): Promise<void> {
    if (this.requested) {
      const elapsed = this.now() - this.lastRequestAt;
      if (elapsed < this.minIntervalMs) {
        await this.sleep(this.minIntervalMs - elapsed);
      }
    }
    this.requested = true;
    this.lastRequestAt = this.now();
  }
}

function toCandidates(results: readonly ParsedResult[], query: SearchQuery): SearchCandidate[] {
  return results.slice(0, query.count ?? 10).map((result, index) => ({
    url: result.url,
    title: result.title,
    snippet: result.snippet,
    provider: 'duckduckgo',
    query: query.query,
    category: query.category,
    rank: index + 1,
  }));
}
