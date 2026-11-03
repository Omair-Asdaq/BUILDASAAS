import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

import { assertSafeOutboundUrl, dispatcherFetch, guardedDispatcher, isPrivateHost } from '@buildasaas/model-gateway';
import type { OutboundGuard, ResolveAll } from '@buildasaas/model-gateway';

import type { WebFetcher, WebFetchOptions } from './ports.js';
import type { WebFetchResult } from './types.js';

/**
 * The real fetcher: what the research phase reads the open web with. A page is **untrusted**, and so is
 * where it points, so the outbound guard the model gateway uses (`assertSafeOutboundUrl`) is not enough
 * on its own here:
 *
 * - **Redirects are followed by hand.** `fetch` follows them silently, so a public page answering `302
 *   Location: http://169.254.169.254/…` would reach the metadata service after the guard approved the
 *   first URL. Every hop is re-validated, and the chain is bounded.
 * - **A name is checked by what it resolves to.** A public-looking host can resolve to a private
 *   address; every resolved address must be public. The default fetch also uses a dispatcher that
 *   validates the DNS answers returned to the socket, even if a later lookup changes.
 * - **The body is bounded and typed.** Only text-like content is read, and only up to `maxBytes`, so a
 *   page cannot exhaust memory or hand the extractor a binary.
 *
 * Everything that can fail is a refusal with a reason (`ok: false`, `body` = the reason), never a throw
 * the pipeline would have to guess the meaning of.
 */
export interface HttpFetcherOptions {
  guard?: OutboundGuard;
  /** The most bytes of a body that are read; the rest is cut and the cut is marked. */
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  userAgent?: string;
  /** Injected for tests; the matching Undici fetch and guarded dispatcher otherwise. */
  fetchImpl?: typeof fetch;
  /** Injected for tests; `dns.lookup` (every address) otherwise. */
  resolve?: (host: string) => Promise<string[]>;
}

export const RESEARCH_USER_AGENT =
  'BuildASaaS-Research/0.1 (evidence collection; respects robots.txt)';

const TEXT_TYPES = [
  'text/html',
  'text/plain',
  'application/xhtml+xml',
  'application/json',
  'text/markdown',
];

async function resolveAll(host: string): Promise<string[]> {
  const answers = await lookup(host, { all: true });
  return answers.map((answer) => answer.address);
}

export class HttpSourceFetcher implements WebFetcher {
  private readonly maxBytes: number;
  private readonly timeoutMs: number;
  private readonly maxRedirects: number;
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly resolve: (host: string) => Promise<string[]>;

  constructor(private readonly options: HttpFetcherOptions = {}) {
    this.maxBytes = options.maxBytes ?? 2_000_000;
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.maxRedirects = options.maxRedirects ?? 5;
    this.userAgent = options.userAgent ?? RESEARCH_USER_AGENT;
    this.fetchImpl = options.fetchImpl;
    this.resolve = options.resolve ?? resolveAll;
  }

  async fetch(url: string, options?: WebFetchOptions): Promise<WebFetchResult> {
    let current = url;
    for (let hop = 0; hop <= this.maxRedirects; hop += 1) {
      let safe: URL;
      try {
        safe = assertSafeOutboundUrl(current, this.options.guard ?? {});
      } catch (error) {
        return refused(error instanceof Error ? error.message : String(error));
      }
      await options?.beforeRequest?.(safe.toString());
      try {
        await this.assertPublicResolution(safe.hostname);
      } catch (error) {
        return refused(error instanceof Error ? error.message : String(error));
      }
      // DNS may be slow and policy can change while it runs.
      await options?.beforeRequest?.(safe.toString());
      let socketPolicyFailed = false;
      let socketPolicyError: unknown;
      const resolveForSocket: ResolveAll = (host, lookupOptions, callback) => {
        void (async () => {
          const addresses = await this.resolve(host);
          try {
            await options?.beforeRequest?.(safe.toString());
          } catch (error) {
            socketPolicyFailed = true;
            socketPolicyError = error;
            throw error;
          }
          const records = addresses.map((address) => ({ address, family: isIP(address) }));
          if (records.some((record) => record.family === 0)) {
            callback(new Error('outbound request blocked: DNS returned an invalid address'), []);
            return;
          }
          const family = lookupOptions.family;
          callback(null, records.filter((record) => family !== 4 && family !== 6 || record.family === family));
        })().catch((error: unknown) => callback(error instanceof Error ? error : new Error('DNS lookup failed'), []));
      };
      const dispatcher = guardedDispatcher({ ...this.options.guard, timeoutMs: this.timeoutMs }, resolveForSocket);
      try {
        // Test fetch implementations can inspect the dispatcher; a custom implementation can ignore it.
        const init = {
          redirect: 'manual',
          headers: { 'user-agent': this.userAgent, accept: 'text/html,text/plain;q=0.9,*/*;q=0.1' },
          signal: AbortSignal.timeout(this.timeoutMs),
          dispatcher,
        } as unknown as RequestInit;
        const response = this.fetchImpl === undefined
          ? await dispatcherFetch(safe, init, dispatcher, this.options.guard)
          : await this.fetchImpl(safe, init);
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location');
          await response.body?.cancel().catch(() => undefined);
          if (location === null) {
            return refused(`redirect ${String(response.status)} without a location`, response.status);
          }
          // Resolved against the hop that sent it, then validated again at the top of the loop.
          current = new URL(location, safe).toString();
          continue;
        }
        const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
        if (!TEXT_TYPES.some((type) => contentType.startsWith(type))) {
          await response.body?.cancel().catch(() => undefined);
          return refused(
            `content type '${contentType || 'none'}' is not text`,
            response.status,
            contentType,
          );
        }
        const body = await this.readBounded(response);
        return { ok: response.ok, status: response.status, contentType, body };
      } catch (error) {
        if (socketPolicyFailed) throw socketPolicyError;
        return refused(`fetch failed: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        await dispatcher.close().catch(() => undefined);
      }
    }
    return refused(`more than ${String(this.maxRedirects)} redirects`);
  }

  private async assertPublicResolution(hostname: string): Promise<void> {
    const host = hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) !== 0) {
      return; // a literal address was already checked by the outbound guard
    }
    const addresses = await this.resolve(host);
    if (addresses.length === 0) {
      throw new Error(`outbound request blocked: '${host}' did not resolve`);
    }
    const internal = addresses.find((address) => isIP(address) === 0 || isPrivateHost(address));
    if (internal !== undefined) {
      throw new Error(
        `outbound request blocked: '${host}' resolves to a private address (${internal})`,
      );
    }
  }

  private async readBounded(response: Response): Promise<string> {
    if (response.body === null) {
      return '';
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let cut = false;
    for (;;) {
      const { done, value } = (await reader.read()) as { done: boolean; value?: Uint8Array };
      if (done || value === undefined) {
        break;
      }
      const room = this.maxBytes - size;
      if (value.byteLength > room) {
        chunks.push(value.subarray(0, room));
        size += room;
        cut = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      size += value.byteLength;
    }
    const text = new TextDecoder().decode(Buffer.concat(chunks));
    return cut ? `${text}\n[truncated at ${String(this.maxBytes)} bytes]` : text;
  }
}

function refused(reason: string, status = 0, contentType = ''): WebFetchResult {
  return { ok: false, status, contentType, body: reason };
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  '#39': "'",
};

/**
 * The readable text of an HTML page: scripts, styles and markup removed, block elements turned into
 * line breaks, entities decoded, whitespace collapsed. Deliberately simple — the extractor reads prose,
 * and a quote it cites must be found in *this* text, so what this returns is the evidence of record.
 */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article|\/blockquote)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (whole, name: string) => {
      const key = name.toLowerCase();
      if (key.startsWith('#x')) {
        return String.fromCodePoint(Number.parseInt(key.slice(2), 16));
      }
      if (key.startsWith('#') && key !== '#39') {
        return String.fromCodePoint(Number(key.slice(1)));
      }
      return ENTITIES[key] ?? whole;
    })
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v\r]+/g, ' ').trim())
    .filter((line) => line !== '')
    .join('\n');
}

/**
 * robots.txt, honoured: the rules for `*` and for this agent's own token, longest match wins, `Allow`
 * beats `Disallow` on a tie. An unreadable robots.txt (404, error) allows; a 401/403 on it disallows the
 * whole host, the conservative reading of "the site does not want to be read".
 */
interface RobotsGroup {
  agents: string[];
  rules: { allow: boolean; prefix: string }[];
  crawlDelaySeconds?: number;
}

/** The groups that apply to this agent: its own, if any name it, otherwise `*`. */
function applicableRobotsGroups(robotsTxt: string, agentToken: string): RobotsGroup[] {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null;
  let lastWasAgent = false;
  for (const raw of robotsTxt.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const match = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (match === null) {
      continue;
    }
    const field = (match[1] ?? '').toLowerCase();
    const value = (match[2] ?? '').trim();
    if (field === 'user-agent') {
      if (current === null || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((field === 'allow' || field === 'disallow') && current !== null) {
      lastWasAgent = false;
      if (value !== '') {
        current.rules.push({ allow: field === 'allow', prefix: value });
      }
    } else if (field === 'crawl-delay' && current !== null) {
      lastWasAgent = false;
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds > 0) {
        current.crawlDelaySeconds = seconds;
      }
    } else {
      lastWasAgent = false;
    }
  }
  const own = groups.filter((group) =>
    group.agents.some((agent) => agentToken.toLowerCase().includes(agent) && agent !== '*'),
  );
  return own.length > 0 ? own : groups.filter((group) => group.agents.includes('*'));
}

export function robotsAllows(
  robotsTxt: string,
  path: string,
  agentToken = 'buildasaas-research',
): boolean {
  const applicable = applicableRobotsGroups(robotsTxt, agentToken);
  let best: { allow: boolean; length: number } | null = null;
  for (const rule of applicable.flatMap((group) => group.rules)) {
    const pattern = rule.prefix.replace(/\*$/, '');
    const anchored = pattern.endsWith('$');
    const prefix = anchored ? pattern.slice(0, -1) : pattern;
    const matches = anchored ? path === prefix : path.startsWith(prefix);
    if (!matches) {
      continue;
    }
    if (
      best === null ||
      prefix.length > best.length ||
      (prefix.length === best.length && rule.allow)
    ) {
      best = { allow: rule.allow, length: prefix.length };
    }
  }
  return best === null || best.allow;
}

/** The `Crawl-delay` this agent is asked to keep, in seconds, or `undefined` when none is set. */
export function robotsCrawlDelay(
  robotsTxt: string,
  agentToken = 'buildasaas-research',
): number | undefined {
  const delays = applicableRobotsGroups(robotsTxt, agentToken)
    .map((group) => group.crawlDelaySeconds)
    .filter((delay): delay is number => delay !== undefined);
  return delays.length === 0 ? undefined : Math.max(...delays);
}

/** The longest Crawl-delay honoured; a site asking for more is read at this pace, and the cap is stated. */
export const MAX_CRAWL_DELAY_MS = 60_000;

/**
 * A fetcher that asks robots.txt first, waits between requests to one host, and converts HTML to text.
 * Wraps the real fetcher; robots.txt is fetched through the same guarded path and cached per origin.
 */
export class PoliteFetcher implements WebFetcher {
  private readonly robots = new Map<string, Promise<string | null>>();
  private readonly lastRequest = new Map<string, number>();
  /** Per host, the site's own Crawl-delay when it asks for more than the default pace. */
  private readonly crawlDelayMs = new Map<string, number>();

  constructor(
    private readonly inner: WebFetcher,
    private readonly options: {
      delayMs?: number;
      now?: () => number;
      sleep?: (ms: number) => Promise<void>;
    } = {},
  ) {}

  async fetch(url: string, options?: WebFetchOptions): Promise<WebFetchResult> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return refused('invalid url');
    }
    const robots = await this.robotsFor(parsed.origin, options);
    if (robots === null) {
      return refused(
        `robots.txt of ${parsed.host} could not be read with permission (401/403): not fetched`,
      );
    }
    if (!robotsAllows(robots, `${parsed.pathname}${parsed.search}`)) {
      return refused(`robots.txt of ${parsed.host} disallows ${parsed.pathname}: not fetched`);
    }
    await this.pace(parsed.host);
    const result = await this.inner.fetch(url, options);
    if (!result.ok || !result.contentType.includes('html')) {
      return result;
    }
    return { ...result, contentType: 'text/plain', body: htmlToText(result.body) };
  }

  private robotsFor(origin: string, options?: WebFetchOptions): Promise<string | null> {
    const cached = this.robots.get(origin);
    if (cached !== undefined) {
      return cached;
    }
    const loading = (async (): Promise<string | null> => {
      await this.pace(new URL(origin).host);
      const result = await this.inner.fetch(`${origin}/robots.txt`, options);
      if (result.status === 401 || result.status === 403) {
        return null;
      }
      const text = result.ok ? result.body : '';
      const delay = robotsCrawlDelay(text);
      if (delay !== undefined) {
        this.crawlDelayMs.set(new URL(origin).host, Math.min(delay * 1_000, MAX_CRAWL_DELAY_MS));
      }
      return text;
    })();
    this.robots.set(origin, loading);
    void loading.catch(() => {
      if (this.robots.get(origin) === loading) this.robots.delete(origin);
    });
    return loading;
  }

  private async pace(host: string): Promise<void> {
    const now = this.options.now ?? ((): number => Date.now());
    const sleep =
      this.options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
    const delay = Math.max(this.options.delayMs ?? 1_000, this.crawlDelayMs.get(host) ?? 0);
    const last = this.lastRequest.get(host);
    if (last !== undefined && now() - last < delay) {
      await sleep(delay - (now() - last));
    }
    this.lastRequest.set(host, now());
  }
}
