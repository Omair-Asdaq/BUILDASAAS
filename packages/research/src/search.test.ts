import { describe, expect, it } from 'vitest';

import {
  DuckDuckGoSearchProvider,
  duckDuckGoTimeframe,
  parseDuckDuckGoResults,
} from './duckduckgo.js';
import { planQueries, parseQueryPlan, templateQueries } from './query-planner.js';
import {
  BraveSearchProvider,
  HttpSearchTransport,
  TavilySearchProvider,
  braveFreshness,
  buildSearchProviders,
  searchProviderChain,
  searchWithFallback,
  selectSources,
  tavilyDays,
  timeframeDays,
} from './search.js';
import type { SearchCandidate, SearchResponse, SearchTransport } from './search.js';
import type { ExtractionModel } from './model-extractor.js';
import { canonicalizeUrl, decodeEntities, domainMatches, unwrapDuckDuckGoUrl } from './url.js';

// ---------------------------------------------------------------------------------------------
// Offline fixtures: the markup DuckDuckGo's two no-script pages serve, plus its failure pages.
// ---------------------------------------------------------------------------------------------

/** `html.duckduckgo.com/html/`: `div.result` rows with `a.result__a` and `.result__snippet`. */
const DDG_HTML = `<!DOCTYPE html><html><body>
<div class="serp__results">
  <div class="result results_links results_links_deep web-result">
    <div class="links_main links_deep result__body">
      <h2 class="result__title">
        <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fforum.example%2Finvoicing%3Futm_source%3Dddg&amp;rut=abc">Invoicing is slow &amp; manual — Forum</a>
      </h2>
      <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fforum.example%2Finvoicing">Freelancers say invoicing is slow and manual.</a>
    </div>
  </div>
  <div class="result results_links results_links_deep web-result">
    <div class="links_main links_deep result__body">
      <h2 class="result__title">
        <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Freviews.example%2Facme">Acme Billing review</a>
      </h2>
      <div class="result__snippet">Acme Billing costs $49 per month. Chasing late payments takes hours.</div>
    </div>
  </div>
</div>
</body></html>`;

/** `lite.duckduckgo.com/lite/`: table rows with `a.result-link`. */
const DDG_LITE = `<!DOCTYPE html><html><body><table>
  <tr><td class="result-title"><a rel="nofollow" class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fjobs.example%2Fbilling-clerk">Billing clerk — Jobs</a></td></tr>
  <tr><td class="result-snippet">Own the invoicing run and chase payments.</td></tr>
</table></body></html>`;

/** Markup this parser does not recognise: no result anchors at all. */
const DDG_DRIFT = `<!DOCTYPE html><html><body><div class="serp">Nothing we know how to read.</div></body></html>`;

const DDG_CHALLENGE = `<html><body><form id="challenge-form" action="/anomaly">
<p>Unfortunately, bots use DuckDuckGo too. Please complete the following challenge.</p>
</form></body></html>`;

const DDG_EMPTY = `<html><body><div class="no-results">No results found for that query.</div></body></html>`;

const BRAVE_JSON = JSON.stringify({
  web: {
    results: [
      { url: 'https://forum.example/invoicing', title: 'Invoicing pain', description: 'slow and manual', age: '2 days ago' },
      { url: 'https://reviews.example/acme', title: 'Acme review', description: '$49 per month' },
    ],
  },
});

const TAVILY_JSON = JSON.stringify({
  results: [
    { url: 'https://forum.example/invoicing', title: 'Invoicing pain', content: 'slow and manual' },
  ],
});

function transport(
  handler: (url: string) => SearchResponse,
): SearchTransport & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    request: (url) => {
      asked.push(url);
      return Promise.resolve(handler(url));
    },
  };
}

const html = (body: string): SearchResponse => ({
  ok: true,
  status: 200,
  contentType: 'text/html',
  body,
});

describe('DuckDuckGo result pages', () => {
  it('reads links, titles and snippets, unwraps uddg and decodes entities', () => {
    const parsed = parseDuckDuckGoResults(DDG_HTML);
    expect(parsed.page).toBe('results');
    expect(parsed.results).toEqual([
      {
        url: 'https://forum.example/invoicing',
        title: 'Invoicing is slow & manual — Forum',
        snippet: 'Freelancers say invoicing is slow and manual.',
      },
      {
        url: 'https://reviews.example/acme',
        title: 'Acme Billing review',
        snippet: 'Acme Billing costs $49 per month. Chasing late payments takes hours.',
      },
    ]);
  });

  it('reads the lite table markup too', () => {
    const parsed = parseDuckDuckGoResults(DDG_LITE);
    expect(parsed.page).toBe('results');
    expect(parsed.results[0]?.url).toBe('https://jobs.example/billing-clerk');
  });

  it('reads a page whose markup drifted, from the redirect parameter alone', () => {
    const drifted = `<html><body><ol><li><a href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fa">A result</a></li></ol></body></html>`;
    const parsed = parseDuckDuckGoResults(drifted);
    expect(parsed.page).toBe('results');
    expect(parsed.results[0]?.url).toBe('https://example.org/a');
  });

  it('reports an empty page, a bot challenge and unreadable markup as themselves', () => {
    expect(parseDuckDuckGoResults(DDG_EMPTY).page).toBe('empty');
    expect(parseDuckDuckGoResults(DDG_CHALLENGE).page).toBe('challenge');
    expect(parseDuckDuckGoResults(DDG_DRIFT).page).toBe('unknown');
    expect(parseDuckDuckGoResults('   ').page).toBe('unknown');
  });

  it('maps a timeframe to the df parameter DuckDuckGo understands', () => {
    expect(duckDuckGoTimeframe('30d')).toBe('d');
    expect(duckDuckGoTimeframe('2 weeks')).toBe('w');
    expect(duckDuckGoTimeframe('6 months')).toBe('m');
    expect(duckDuckGoTimeframe('1y')).toBe('y');
    expect(duckDuckGoTimeframe('')).toBeNull();
    expect(duckDuckGoTimeframe('whenever')).toBeNull();
  });
});

describe('the DuckDuckGo provider', () => {
  it('reads the fixed html endpoint and returns ranked candidates', async () => {
    const http = transport(() => html(DDG_HTML));
    const provider = new DuckDuckGoSearchProvider({ transport: http, minIntervalMs: 0 });
    const candidates = await provider.search({ query: 'invoicing pain', category: 'community' });
    expect(http.asked[0]).toMatch(/^https:\/\/html\.duckduckgo\.com\/html\/\?q=invoicing\+pain$/);
    expect(candidates).toHaveLength(2);
    expect(candidates[0]).toMatchObject({
      provider: 'duckduckgo',
      category: 'community',
      query: 'invoicing pain',
      rank: 1,
    });
  });

  it('sends the timeframe as df and names the include domain with site:', async () => {
    const http = transport(() => html(DDG_HTML));
    const provider = new DuckDuckGoSearchProvider({ transport: http, minIntervalMs: 0 });
    await provider.search({
      query: 'invoicing pain',
      category: 'community',
      timeframe: '90d',
      includeDomains: ['forum.example'],
    });
    expect(http.asked[0]).toContain('df=d');
    expect(decodeURIComponent(http.asked[0] ?? '')).toContain('site:forum.example');
  });

  it('tries the lite page once when the primary markup cannot be read', async () => {
    const http = transport((url) => html(url.includes('/lite/') ? DDG_LITE : DDG_DRIFT));
    const provider = new DuckDuckGoSearchProvider({ transport: http, minIntervalMs: 0 });
    const candidates = await provider.search({ query: 'jobs', category: 'job' });
    expect(http.asked).toHaveLength(2);
    expect(candidates[0]?.url).toBe('https://jobs.example/billing-clerk');
  });

  it('fails closed on a bot challenge, a rate limit and unreadable markup — without retrying', async () => {
    const challenge = transport(() => html(DDG_CHALLENGE));
    await expect(
      new DuckDuckGoSearchProvider({ transport: challenge, minIntervalMs: 0 }).search({
        query: 'q',
        category: 'market',
      }),
    ).rejects.toThrow(/bot challenge/);
    expect(challenge.asked).toHaveLength(1);

    const limited = transport(() => ({ ok: false, status: 429, contentType: '', body: '' }));
    await expect(
      new DuckDuckGoSearchProvider({ transport: limited, minIntervalMs: 0 }).search({
        query: 'q',
        category: 'market',
      }),
    ).rejects.toThrow(/rate-limited/);
    expect(limited.asked).toHaveLength(1);

    const drift = transport(() => html(DDG_DRIFT));
    await expect(
      new DuckDuckGoSearchProvider({ transport: drift, minIntervalMs: 0 }).search({
        query: 'q',
        category: 'market',
      }),
    ).rejects.toThrow(/markup could not be read/);
    expect(drift.asked).toHaveLength(2);
  });

  it('serialises and paces queries rather than bursting them', async () => {
    let clock = 0;
    const sleeps: number[] = [];
    const http = transport(() => html(DDG_HTML));
    const provider = new DuckDuckGoSearchProvider({
      transport: http,
      minIntervalMs: 1_500,
      now: () => clock,
      sleep: (ms) => {
        sleeps.push(ms);
        clock += ms;
        return Promise.resolve();
      },
    });
    await Promise.all([
      provider.search({ query: 'one', category: 'market' }),
      provider.search({ query: 'two', category: 'review' }),
    ]);
    expect(http.asked).toHaveLength(2);
    expect(sleeps).toEqual([1_500]);
  });

  it('returns nothing, not an error, when the page says there are no results', async () => {
    const http = transport(() => html(DDG_EMPTY));
    await expect(
      new DuckDuckGoSearchProvider({ transport: http, minIntervalMs: 0 }).search({
        query: 'q',
        category: 'market',
      }),
    ).resolves.toEqual([]);
  });
});

describe('the keyed providers', () => {
  it('sends the Brave key in a header and maps freshness', async () => {
    const http = transport(() => ({
      ok: true,
      status: 200,
      contentType: 'application/json',
      body: BRAVE_JSON,
    }));
    const provider = new BraveSearchProvider(http, 'brave-key');
    const candidates = await provider.search({
      query: 'invoicing',
      category: 'review',
      timeframe: '30d',
    });
    expect(http.asked[0]).toContain('https://api.search.brave.com/res/v1/web/search?');
    expect(http.asked[0]).toContain('freshness=pm');
    expect(http.asked[0]).not.toContain('brave-key');
    expect(candidates[0]).toMatchObject({ provider: 'brave', rank: 1, publishedAt: '2 days ago' });
  });

  it('names a rejected Brave key instead of reporting no results', async () => {
    const http = transport(() => ({ ok: false, status: 401, contentType: '', body: '' }));
    await expect(new BraveSearchProvider(http, 'bad').search({ query: 'q', category: 'market' })).rejects.toThrow(
      /rejected the API key/,
    );
  });

  it('posts the Tavily query with the key in a bearer header, never in the body or url', async () => {
    const seen: { url: string; body: string; headers: Record<string, string> }[] = [];
    const http: SearchTransport = {
      request: (url, init) => {
        seen.push({
          url,
          body: init?.body ?? '',
          headers: init?.headers ?? {},
        });
        return Promise.resolve({ ok: true, status: 200, contentType: 'application/json', body: TAVILY_JSON });
      },
    };
    const candidates = await new TavilySearchProvider(http, 'tavily-key').search({
      query: 'invoicing',
      category: 'competitor',
      timeframe: '90d',
    });
    expect(seen[0]?.url).toBe('https://api.tavily.com/search');
    expect(seen[0]?.headers.authorization).toBe('Bearer tavily-key');
    expect(seen[0]?.body).not.toContain('tavily-key');
    expect(seen[0]?.body).toContain('"days":90');
    expect(candidates[0]).toMatchObject({ provider: 'tavily' });
  });

  it('maps timeframes for both keyed providers', () => {
    expect(braveFreshness('1d')).toBe('pd');
    expect(braveFreshness('7d')).toBe('pw');
    expect(braveFreshness('90d')).toBe('pm');
    expect(braveFreshness('2y')).toBe('py');
    expect(braveFreshness('')).toBeNull();
    expect(timeframeDays('3 weeks')).toBe(21);
    expect(tavilyDays('30d')).toBe(30);
    expect(tavilyDays('soon')).toBeNull();
  });
});

describe('provider selection and fallback', () => {
  it('uses DuckDuckGo for auto, with no key — and refuses to guess which service a key belongs to', () => {
    expect(searchProviderChain({ provider: 'auto', allowFallback: true })).toEqual({
      chain: ['duckduckgo'],
      problem: null,
    });
    expect(searchProviderChain({ provider: 'auto', allowFallback: true, apiKey: 'k' }).chain).toEqual([
      'duckduckgo',
    ]);
  });

  it('says why there is no route instead of searching nothing', () => {
    expect(searchProviderChain({ provider: 'none', allowFallback: true }).problem).toMatch(/switched off/);
    expect(
      searchProviderChain({ provider: 'auto', allowFallback: true, duckduckgoEnabled: false }).problem,
    ).toMatch(/cannot find sources/);
    expect(
      searchProviderChain({ provider: 'brave', allowFallback: false, apiKey: '' }).problem,
    ).toMatch(/API key is required/);
  });

  it('builds a keyed provider and a recorded DuckDuckGo fallback when its key is set', () => {
    const config = { provider: 'brave' as const, allowFallback: true, apiKey: 'k' };
    expect(searchProviderChain(config).chain).toEqual(['brave', 'duckduckgo']);
    const providers = buildSearchProviders(['brave', 'duckduckgo'], transport(() => html(DDG_HTML)), config);
    expect(providers.map((provider) => provider.name)).toEqual(['brave', 'duckduckgo']);
  });

  it('records the failed provider and the one that answered, and never falls back silently', async () => {
    const failing = { name: 'brave', search: () => Promise.reject(new Error('Brave Search failed (HTTP 500)')) };
    const answering = {
      name: 'duckduckgo',
      search: () => Promise.resolve([candidate({ url: 'https://forum.example/a' })]),
    };
    const result = await searchWithFallback([failing, answering], [
      { query: 'q', category: 'community' },
    ]);
    expect(result.provider).toBe('duckduckgo');
    expect(result.attempts).toEqual([
      { provider: 'brave', ok: false, error: 'Brave Search failed (HTTP 500)', resultCount: 0 },
      { provider: 'duckduckgo', ok: true, error: null, resultCount: 1 },
    ]);
  });

  it('reports every attempt and no provider when nothing answered', async () => {
    const result = await searchWithFallback(
      [{ name: 'duckduckgo', search: () => Promise.reject(new Error('blocked')) }],
      [{ query: 'q', category: 'market' }],
    );
    expect(result.provider).toBeNull();
    expect(result.candidates).toEqual([]);
    expect(result.attempts[0]).toMatchObject({ provider: 'duckduckgo', ok: false, error: 'blocked' });
  });
});

function candidate(overrides: Partial<SearchCandidate> = {}): SearchCandidate {
  return {
    url: 'https://example.com/a',
    title: 'A',
    snippet: 's',
    provider: 'duckduckgo',
    query: 'q',
    category: 'market',
    rank: 1,
    ...overrides,
  };
}

describe('URL canonicalisation', () => {
  it('unwraps a DuckDuckGo redirect and decodes its entities', () => {
    expect(unwrapDuckDuckGoUrl('//duckduckgo.com/l/?uddg=https%3A%2F%2Fa.example%2Fx%3Fa%3D1%26amp%3Bb%3D2')).toBe(
      'https://a.example/x?a=1&b=2',
    );
    expect(unwrapDuckDuckGoUrl('https://a.example/x')).toBe('https://a.example/x');
    expect(decodeEntities('a &amp; b &#39;c&#39; &hellip;')).toBe("a & b 'c' …");
  });

  it('lowercases the host, drops the fragment and tracking parameters, and normalises a trailing slash', () => {
    expect(
      canonicalizeUrl('https://Example.COM/Path/?utm_source=ddg&gclid=1&fbclid=2&id=7#section'),
    ).toBe('https://example.com/Path?id=7');
    expect(canonicalizeUrl('https://example.com/a/?page=2')).toBe('https://example.com/a?page=2');
  });

  it('refuses http, credentials, private and link-local addresses, and junk', () => {
    for (const raw of [
      'http://example.com/a',
      'https://user:pass@example.com/a',
      'https://127.0.0.1/a',
      'https://169.254.169.254/latest/meta-data/',
      'https://[::1]/a',
      'https://10.0.0.5/a',
      'not a url',
      '',
    ]) {
      expect(canonicalizeUrl(raw)).toBeNull();
    }
  });

  it('matches a domain and its subdomains', () => {
    expect(domainMatches('forum.example.com', 'example.com')).toBe(true);
    expect(domainMatches('example.com', 'example.com')).toBe(true);
    expect(domainMatches('notexample.com', 'example.com')).toBe(false);
  });
});

describe('selecting the run’s sources', () => {
  const options = { maxSources: 25, perHost: 2 };

  it('includes, excludes and marks duplicates — every candidate gets a decision', () => {
    const selection = selectSources(
      [
        candidate({ url: 'https://a.example/1', category: 'market', rank: 1 }),
        candidate({ url: 'https://a.example/1?utm_source=x', category: 'market', rank: 2 }),
        candidate({ url: 'https://b.example/2', category: 'review', rank: 3 }),
        candidate({ url: 'https://c.example/3', category: 'community', rank: 4 }),
        candidate({ url: 'http://d.example/4', category: 'trend', rank: 5 }),
        candidate({ url: 'https://169.254.169.254/x', category: 'trend', rank: 6 }),
      ],
      options,
    );
    expect(selection.included.map((entry) => entry.url)).toEqual([
      'https://a.example/1',
      'https://b.example/2',
      'https://c.example/3',
    ]);
    const duplicate = selection.decisions.find((entry) => entry.status === 'duplicate');
    expect(duplicate?.reason).toMatch(/already found/);
    expect(
      selection.decisions.filter((entry) => entry.status === 'excluded').map((entry) => entry.reason),
    ).toEqual([
      'not a fetchable https url, or it points at a private address',
      'not a fetchable https url, or it points at a private address',
    ]);
  });

  it('applies the include and exclude domain filters', () => {
    const selection = selectSources(
      [
        candidate({ url: 'https://forum.example.com/1', category: 'community' }),
        candidate({ url: 'https://spam.example.net/2', category: 'market' }),
        candidate({ url: 'https://blog.example.org/3', category: 'trend' }),
      ],
      { ...options, includeDomains: ['example.com'], excludeDomains: ['spam.example.net'] },
    );
    expect(selection.included.map((entry) => entry.url)).toEqual(['https://forum.example.com/1']);
    expect(
      selection.decisions.filter((entry) => entry.status === 'excluded').map((entry) => entry.reason),
    ).toEqual([
      'its domain is excluded (spam.example.net)',
      'its domain is not on the include list (blog.example.org)',
    ]);
  });

  it('caps per host, caps the run, and covers a new category before stacking one', () => {
    const many = [
      ...Array.from({ length: 5 }, (_unused, index) =>
        candidate({ url: `https://same.example/${String(index)}`, category: 'market', rank: index + 1 }),
      ),
      candidate({ url: 'https://other.example/r', category: 'review', rank: 9 }),
    ];
    const capped = selectSources(many, { maxSources: 3, perHost: 2 });
    expect(capped.included.map((entry) => entry.url)).toEqual([
      'https://same.example/0',
      'https://other.example/r',
      'https://same.example/1',
    ]);
    expect(capped.decisions.some((entry) => entry.reason?.includes('per host'))).toBe(true);

    const limited = selectSources(many, { maxSources: 1, perHost: 2 });
    expect(limited.included).toHaveLength(1);
    expect(limited.decisions.some((entry) => entry.reason?.includes('source cap'))).toBe(true);
  });
});

describe('the search transport', () => {
  it('refuses a host that is not allowlisted, and a private address', async () => {
    const transportUnderTest = new HttpSearchTransport({
      allowedHosts: ['html.duckduckgo.com'],
      fetchImpl: () => Promise.reject(new Error('the network must not be reached')),
    });
    const refusedHost = await transportUnderTest.request('https://evil.example/search');
    expect(refusedHost.ok).toBe(false);
    expect(refusedHost.body).toMatch(/not allowlisted/);
    const refusedPrivate = await transportUnderTest.request('https://127.0.0.1/search');
    expect(refusedPrivate.ok).toBe(false);
    expect(refusedPrivate.body).toMatch(/private or link-local/);
  });

  it('reports a name that resolves to a private address', async () => {
    const transportUnderTest = new HttpSearchTransport({
      allowedHosts: ['html.duckduckgo.com'],
      resolve: () => Promise.resolve(['10.0.0.7']),
      fetchImpl: () => Promise.reject(new Error('the network must not be reached')),
    });
    const refused = await transportUnderTest.request('https://html.duckduckgo.com/html/?q=x');
    expect(refused.ok).toBe(false);
    expect(refused.body).toMatch(/resolves to a private address/);
  });
});

describe('the query planner', () => {
  const brief = { goal: 'Find invoicing pains', market: 'invoicing', geography: ['UK'] };

  it('uses the model’s queries when they are readable, capped and deduplicated', () => {
    const reply = JSON.stringify({
      queries: [
        { query: 'invoicing pain forums', category: 'community', rationale: 'forums' },
        { query: 'invoicing pain forums', category: 'review', rationale: 'dup' },
        { query: 'acme billing reviews', category: 'review', rationale: 'reviews' },
        { query: 'not a real category', category: 'astrology', rationale: 'x' },
      ],
    });
    expect(parseQueryPlan(reply)).toEqual([
      { query: 'invoicing pain forums', category: 'community', rationale: 'forums' },
      { query: 'acme billing reviews', category: 'review', rationale: 'reviews' },
    ]);
    expect(parseQueryPlan('no json')).toBeNull();
    expect(parseQueryPlan('{"queries": []}')).toBeNull();
  });

  it('falls back to the deterministic categories and says the model did not plan', async () => {
    const model: ExtractionModel = { complete: () => Promise.resolve({ text: 'sorry, no' }) };
    const plan = await planQueries(brief, model);
    expect(plan.source).toBe('template');
    expect(plan.detail).toMatch(/deterministic category queries/);
    expect(plan.queries.map((entry) => entry.category)).toEqual([
      'market',
      'industry',
      'competitor',
      'regulation',
      'community',
      'review',
      'trend',
      'job',
    ]);
    expect(plan.queries[0]?.query).toContain('invoicing');
    expect(plan.queries[0]?.query).toContain('UK');
  });

  it('names a failed model call and still searches', async () => {
    const plan = await planQueries(brief, {
      complete: () => Promise.reject(new Error('provider timeout')),
    });
    expect(plan.source).toBe('template');
    expect(plan.detail).toMatch(/provider timeout/);
  });

  it('asks for only the categories still missing in a gap round', () => {
    const gap = templateQueries({ ...brief, categories: ['regulation', 'job'] });
    expect(gap.map((entry) => entry.category)).toEqual(['regulation', 'job']);
  });
});
