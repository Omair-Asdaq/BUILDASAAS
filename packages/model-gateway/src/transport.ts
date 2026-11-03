/**
 * Minimal HTTP surface so adapters are testable without a network and without depending on
 * DOM/undici globals. `defaultTransport` wraps `fetch` **and guards the outbound request** (scheme,
 * host, credentials) — the classic SSRF hole in AI-written code.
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
  /** The caller's abort, when it has one. Combined with the guard's timeout, never instead of it. */
  signal?: AbortSignal;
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

/** Conservative non-global IPv4 ranges, including cloud metadata and documentation ranges. */
const IPV4_PRIVATE = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./, // link-local, e.g. 169.254.169.254 metadata
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, // shared carrier-grade NAT
  /^0\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.0\.(0|2)\./, // all of 192.0.0.0/24, including its public anycast exceptions
  /^192\.88\.99\./,
  /^198\.(18|19)\./,
  /^198\.51\.100\./,
  /^203\.0\.113\./,
  /^(22[4-9]|23\d|24\d|25[0-5])\./, // multicast and reserved
];

/** Convert a validated, URL-normalized IPv6 address to its numeric representation. */
function ipv6Number(host: string): bigint {
  const [before = '', after = ''] = host.split('::');
  const left = before === '' ? [] : before.split(':');
  const right = after === '' ? [] : after.split(':');
  const groups = host.includes('::')
    ? [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right]
    : left;
  return groups.reduce((value, group) => (value << 16n) | BigInt(`0x${group}`), 0n);
}

function withinIpv6(value: bigint, prefix: bigint, length: number): boolean {
  const shift = BigInt(128 - length);
  return value >> shift === prefix >> shift;
}

function privateEmbeddedIpv4(value: bigint): boolean {
  const address = [24n, 16n, 8n, 0n].map((shift) => Number((value >> shift) & 255n)).join('.');
  return IPV4_PRIVATE.some((pattern) => pattern.test(address));
}

/**
 * True for selected non-global hosts and translated private IPv4 destinations, including the IPv6 forms the
 * WHATWG URL parser actually emits. `new URL` normalises `[::ffff:127.0.0.1]` to `[::ffff:7f00:1]`
 * and `::` stays `::`, so bracket-stripped string matching alone misses the SSRF holes; IPv4-mapped
 * IPv6 (`::ffff:…`) is blocked wholesale because legitimate public hosts are not addressed that way.
 * This conservative static list is not a complete egress firewall.
 */
export function isPrivateHost(rawHostname: string): boolean {
  let host = rawHostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (isIP(host) === 6) {
    try {
      host = new URL(`http://[${host}]/`).hostname.slice(1, -1);
    } catch {
      return true;
    }
  }
  if (host === '') {
    return true;
  }
  if (host === 'localhost' || host === '::' || host === '::1') {
    return true;
  }
  if (host.startsWith('::ffff:')) {
    return true;
  }
  if (isIP(host) === 6) {
    const address = ipv6Number(host);
    const nonGlobal: [bigint, number][] = [
      [0n, 96], // deprecated IPv4-compatible form and unspecified / loopback
      [0x0064ff9b000100000000000000000000n, 48], // local-use translation
      [0x01000000000000000000000000000000n, 63], // discard-only and dummy
      [0x20010000000000000000000000000000n, 32], // Teredo
      [0x20010002000000000000000000000000n, 48], // benchmarking
      [0x20010db8000000000000000000000000n, 32], // documentation
      [0x3fff0000000000000000000000000000n, 20], // documentation
      [0x5f000000000000000000000000000000n, 16], // segment-routing SIDs
      [0xfc000000000000000000000000000000n, 7], // unique local
      [0xfe800000000000000000000000000000n, 10], // link local
      [0xff000000000000000000000000000000n, 8], // multicast
    ];
    if (nonGlobal.some(([prefix, length]) => withinIpv6(address, prefix, length))) return true;
    // These translation/tunnel forms carry an IPv4 destination. Apply the same IPv4 policy.
    if (withinIpv6(address, 0x0064ff9b000000000000000000000000n, 96)) {
      return privateEmbeddedIpv4(address);
    }
    if (withinIpv6(address, 0x20020000000000000000000000000000n, 16)) {
      return privateEmbeddedIpv4(address >> 80n);
    }
    return false;
  }
  return isIP(host) === 4 && IPV4_PRIVATE.some((pattern) => pattern.test(host));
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

/**
 * The signal one guarded request is sent under: the caller's own abort, when it has one, **combined**
 * with the guard's timeout — never substituted for it. `AbortSignal.any` (Node 20+) keeps both sources
 * live, so a caller that offers no signal keeps exactly the timeout it had before, and a caller that
 * offers one gains a second way to end the call rather than losing the ceiling.
 */
export function requestSignal(
  init: Pick<HttpRequestInit, 'signal'>,
  timeoutMs: number,
): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return init.signal === undefined ? timeout : AbortSignal.any([init.signal, timeout]);
}

export type ResolveAll = (
  hostname: string,
  options: LookupOptions & { all: true },
  callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

/** Validate the same DNS answers that are returned to the socket, avoiding a second DNS lookup. */
export function guardedLookup(guard: OutboundGuard, resolve: ResolveAll = lookup): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
      if (error !== null) { callback(error, '', 0); return; }
      const localDev = guard.allowInsecureLocalhost === true && hostname.toLowerCase() === 'localhost';
      const bad = addresses.find(({ address, family }) =>
        isIP(address) !== family ||
        (localDev ? address !== '127.0.0.1' && address !== '::1' : isPrivateHost(address)),
      );
      if (bad !== undefined || addresses.length === 0) {
        callback(new Error('outbound request blocked: DNS resolved to an unsafe or empty address set'), '', 0);
        return;
      }
      if (options.all === true) {
        callback(null, addresses);
      } else {
        const first = addresses[0]!;
        callback(null, first.address, first.family);
      }
    });
  };
}

/** Dispatcher for clients that need the checked lookup but manage HTTP redirects themselves. */
export function guardedDispatcher(guard: OutboundGuard = {}, resolve?: ResolveAll): Agent {
  const timeoutMs = guard.timeoutMs ?? 30_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`outbound guard: timeoutMs must be a positive finite number (got ${String(guard.timeoutMs)})`);
  }
  return new Agent({ ...dispatcherTimeouts(timeoutMs), connect: { lookup: guardedLookup(guard, resolve) } });
}

/** Use the same Undici version as the dispatcher; Node's bundled fetch may use an incompatible one. */
export async function dispatcherFetch(
  url: URL, init: RequestInit, dispatcher: Agent, guard: OutboundGuard = {},
): Promise<Response> {
  const request = init as unknown as NonNullable<Parameters<typeof undiciFetch>[1]>;
  const safe = assertSafeOutboundUrl(url.toString(), guard);
  return await undiciFetch(safe, { ...request, redirect: 'manual', dispatcher }) as unknown as Response;
}

export function guardedTransport(guard: OutboundGuard = {}, resolve?: ResolveAll): Transport {
  const timeoutMs = guard.timeoutMs ?? 30_000;
  const dispatcher = guardedDispatcher(guard, resolve);
  return async (url, init) => {
    const safe = assertSafeOutboundUrl(url, guard);
    const response = await undiciFetch(safe, {
      ...init,
      // Do not follow even same-origin redirects: the destination has not passed this guard. Return
      // the 3xx to the adapter as a non-success response instead of a retriable network exception.
      redirect: 'manual',
      signal: requestSignal(init, timeoutMs),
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
