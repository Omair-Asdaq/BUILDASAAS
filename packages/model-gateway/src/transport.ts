/**
 * Minimal HTTP surface so adapters are testable without a network and without depending on
 * DOM/undici globals. `defaultTransport` wraps `fetch` **and guards the outbound request** (scheme,
 * host, credentials) — the classic SSRF hole in AI-written code.
 *
 * A URL check alone is not enough: the name it approves is resolved again by the socket, so a name
 * that answers publicly when checked and privately when connected walks straight past it, and a
 * redirect is never checked at all. `guardedLookup` validates the addresses the socket actually
 * receives, and `redirect: 'manual'` means a 3xx is returned to the adapter instead of followed.
 */
import { lookup } from 'node:dns';
import type { LookupAddress, LookupOptions } from 'node:dns';
import { isIP } from 'node:net';
import type { LookupFunction } from 'node:net';

import { Agent, fetch as undiciFetch } from 'undici';

export interface HttpRequestInit {
  method: string;
  headers: Record<string, string>;
  body?: string;
}

export interface HttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
  /** The raw body as it arrives, for a streamed (`text/event-stream`) response. */
  body?: AsyncIterable<Uint8Array> | null;
}

export type Transport = (url: string, init: HttpRequestInit) => Promise<HttpResponse>;

export interface OutboundGuard {
  /** Allow plain `http` to localhost only (local dev / self-hosted gateway). */
  allowInsecureLocalhost?: boolean;
  /** If set, only these hosts may be reached. */
  allowedHosts?: string[];
  timeoutMs?: number;
}

const LOCALHOST = new Set(['localhost', '127.0.0.1', '::1']);

/** IPv4 loopback, private and link-local ranges — including the cloud metadata address. */
const IPV4_PRIVATE = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./, // link-local, e.g. 169.254.169.254 metadata
  /^0\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
];

/**
 * True for loopback, private, link-local and unspecified hosts, including the IPv6 forms the
 * WHATWG URL parser actually emits. `new URL` normalises `[::ffff:127.0.0.1]` to `[::ffff:7f00:1]`
 * and `::` stays `::`, so bracket-stripped string matching alone misses the SSRF holes; IPv4-mapped
 * IPv6 (`::ffff:…`) is blocked wholesale because legitimate public hosts are not addressed that way.
 */
export function isPrivateHost(rawHostname: string): boolean {
  const host = rawHostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === '') {
    return true;
  }
  if (host === '::' || host === '::1') {
    return true;
  }
  if (host.startsWith('::ffff:')) {
    return true;
  }
  if (/^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host)) {
    return true;
  }
  return IPV4_PRIVATE.some((pattern) => pattern.test(host));
}

/** Reject an outbound URL that could be used to reach internal services or leak credentials. */
export function assertSafeOutboundUrl(rawUrl: string, guard: OutboundGuard = {}): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('outbound request blocked: invalid url');
  }

  const hostname = url.hostname;
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const allowLocal = guard.allowInsecureLocalhost === true && LOCALHOST.has(host);

  if (url.protocol !== 'https:' && !(allowLocal && url.protocol === 'http:')) {
    throw new Error(`outbound request blocked: scheme '${url.protocol}' is not allowed`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error('outbound request blocked: credentials in the url are not allowed');
  }
  if (isPrivateHost(hostname) && !allowLocal) {
    throw new Error(`outbound request blocked: private or link-local host '${hostname}'`);
  }
  if (
    guard.allowedHosts !== undefined &&
    !guard.allowedHosts.some((entry) => entry.toLowerCase() === host)
  ) {
    throw new Error(`outbound request blocked: host '${hostname}' is not allowlisted`);
  }
  return url;
}

/** Coerce a possibly-untrusted provider field to a non-negative integer. */
export function toFiniteInt(value: unknown, fallback = 0): number {
  const n =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fallback;
}

/**
 * The waits the HTTP client allows, from the guard's one timeout. Node's built-in `fetch` waits at most
 * 300 s for a response to start (undici's default `headersTimeout`) and 300 s between body chunks,
 * whatever the abort signal allows. Measured in a live pass (L27, 2026-10-17): every reasoning call that
 * ran past that failed at about 307 s with `fetch failed`, under a 600 s request timeout. Those calls were
 * retried, and whatever the provider billed for them was never reported.
 */
export function dispatcherTimeouts(timeoutMs: number): { headersTimeout: number; bodyTimeout: number } {
  return { headersTimeout: timeoutMs, bodyTimeout: timeoutMs };
}

/** The DNS resolver shape a socket lookup takes, injectable so a test needs no network. */
export type ResolveAll = (
  hostname: string,
  options: LookupOptions & { all: true },
  callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

/**
 * Validate the same DNS answers the socket is about to connect to, so the check and the connection
 * cannot disagree. The guard's own rules decide: a local-dev guard admits only loopback, and every
 * other guard admits only global addresses. An empty or partly-unsafe answer set is refused whole —
 * pinning the good half of a rebinding answer would still let the bad half through on the next try.
 */
export function guardedLookup(guard: OutboundGuard, resolve: ResolveAll = lookup): LookupFunction {
  const localDev = guard.allowInsecureLocalhost === true;
  return (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
      if (error !== null) {
        callback(error, '', 0);
        return;
      }
      const unsafe = addresses.find(
        ({ address, family }) =>
          isIP(address) !== family ||
          (localDev ? address !== '127.0.0.1' && address !== '::1' : isPrivateHost(address)),
      );
      if (unsafe !== undefined || addresses.length === 0) {
        callback(
          new Error('outbound request blocked: DNS resolved to an unsafe or empty address set'),
          '',
          0,
        );
        return;
      }
      const first = addresses[0] as LookupAddress;
      // `LookupFunction` declares the single-address form; when the caller asked for every answer
      // (`all: true`) the same callback is given the whole array, which is what undici expects.
      const reply = callback as unknown as (
        error: NodeJS.ErrnoException | null,
        addresses: string | LookupAddress[],
        family: number,
      ) => void;
      if (options.all === true) {
        reply(null, addresses, 0);
        return;
      }
      reply(null, first.address, first.family);
    });
  };
}

/**
 * The dispatcher every guarded request uses: the checked lookup, on the guard's timeout. Kept separate
 * from `guardedTransport` so a client that manages its own redirects can still take the lookup.
 */
export function guardedDispatcher(guard: OutboundGuard = {}, resolve?: ResolveAll): Agent {
  const timeoutMs = guard.timeoutMs ?? 30_000;
  return new Agent({
    ...dispatcherTimeouts(timeoutMs),
    connect: { lookup: guardedLookup(guard, resolve) },
  });
}

export function guardedTransport(guard: OutboundGuard = {}): Transport {
  const timeoutMs = guard.timeoutMs ?? 30_000;
  // A non-finite or non-positive timeout would make `AbortSignal.timeout` throw per request (or fire
  // immediately), so reject it once, up front, rather than failing on every call.
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(
      `outbound guard: timeoutMs must be a positive finite number (got ${String(guard.timeoutMs)})`,
    );
  }
  const dispatcher = guardedDispatcher(guard);
  return async (url, init) => {
    const safe = assertSafeOutboundUrl(url, guard);
    const response = await undiciFetch(safe, {
      ...init,
      // Not followed: the destination of a redirect never passed the guard, so the 3xx goes back to
      // the adapter as a non-success response rather than becoming a request this guard never saw.
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      dispatcher,
    });
    return {
      ok: response.ok,
      status: response.status,
      json: (): Promise<unknown> => response.json(),
      text: () => response.text(),
      // A web `ReadableStream` is async-iterable in Node, which is all a streamed read needs.
      body: response.body as AsyncIterable<Uint8Array> | null,
    };
  };
}

/** Default transport: https only, no private hosts, 30s timeout. */
export const defaultTransport: Transport = guardedTransport();
