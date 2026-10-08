/**
 * Minimal HTTP surface so adapters are testable without a network and without depending on
 * DOM/undici globals. `defaultTransport` wraps the global `fetch` **and guards the outbound
 * request** (scheme, host, credentials) — the classic SSRF hole in AI-written code.
 */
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
}

export type Transport = (url: string, init: HttpRequestInit) => Promise<HttpResponse>;

export interface OutboundGuard {
  /** Allow plain `http` to localhost only (local dev / self-hosted gateway). */
  allowInsecureLocalhost?: boolean;
  /** If set, only these hosts may be reached. */
  allowedHosts?: string[];
  timeoutMs?: number;
}

const LOCALHOST = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** Loopback, private and link-local ranges — including the cloud metadata address. */
const PRIVATE_HOST = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./, // link-local, e.g. 169.254.169.254 metadata
  /^0\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^\[?::1\]?$/,
  /^\[?f[cd][0-9a-f]{2}:/i, // unique-local
  /^\[?fe80:/i, // link-local v6
];

/** Reject an outbound URL that could be used to reach internal services or leak credentials. */
export function assertSafeOutboundUrl(rawUrl: string, guard: OutboundGuard = {}): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('outbound request blocked: invalid url');
  }

  const hostname = url.hostname;
  const allowLocal = guard.allowInsecureLocalhost === true && LOCALHOST.has(hostname);

  if (url.protocol !== 'https:' && !(allowLocal && url.protocol === 'http:')) {
    throw new Error(`outbound request blocked: scheme '${url.protocol}' is not allowed`);
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error('outbound request blocked: credentials in the url are not allowed');
  }
  if (PRIVATE_HOST.some((pattern) => pattern.test(hostname)) && !allowLocal) {
    throw new Error(`outbound request blocked: private or link-local host '${hostname}'`);
  }
  if (guard.allowedHosts !== undefined && !guard.allowedHosts.includes(hostname)) {
    throw new Error(`outbound request blocked: host '${hostname}' is not allowlisted`);
  }
  return url;
}

/** Coerce a possibly-untrusted provider field to a non-negative integer. */
export function toFiniteInt(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fallback;
}

export function guardedTransport(guard: OutboundGuard = {}): Transport {
  const timeoutMs = guard.timeoutMs ?? 30_000;
  return async (url, init) => {
    const safe = assertSafeOutboundUrl(url, guard);
    const response = await fetch(safe, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    return {
      ok: response.ok,
      status: response.status,
      json: (): Promise<unknown> => response.json(),
      text: () => response.text(),
    };
  };
}

/** Default transport: https only, no private hosts, 30s timeout. */
export const defaultTransport: Transport = guardedTransport();
