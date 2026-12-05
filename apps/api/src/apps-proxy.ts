import type { Context, Hono } from 'hono';

import type { ProductLocator } from './ports.js';

/** Which methods reach a generated product. Read-only by default: a model-written app gets no writes. */
const DEFAULT_METHODS = 'GET,HEAD';
/** How long one proxied request may take before the proxy gives up on the product. */
const DEFAULT_TIMEOUT_MS = 15_000;

export interface AppsProxyOptions {
  products: ProductLocator;
  /** Comma-separated; only the methods listed are proxied. `PRODUCT_PROXY_METHODS`. */
  methods?: string;
  /** `PRODUCT_PROXY_TIMEOUT_MS`. */
  timeoutMs?: number;
}

export interface AppsProxyConfig {
  methods: ReadonlySet<string>;
  timeoutMs: number;
}

/**
 * Reads the proxy's own configuration. A configured method is uppercased and validated against the ones
 * this proxy knows how to forward, so a typo refuses at boot rather than silently proxying nothing.
 */
export function loadAppsProxyConfig(env: NodeJS.ProcessEnv = process.env): AppsProxyConfig {
  const raw = (env.PRODUCT_PROXY_METHODS ?? DEFAULT_METHODS).trim();
  const methods = new Set(
    raw
      .split(',')
      .map((entry) => entry.trim().toUpperCase())
      .filter((entry) => entry !== ''),
  );
  if (methods.size === 0) {
    throw new Error('PRODUCT_PROXY_METHODS names no method; a proxy with no method proxies nothing');
  }
  for (const method of methods) {
    if (!/^[A-Z]+$/.test(method)) {
      throw new Error(`PRODUCT_PROXY_METHODS: '${method}' is not an HTTP method name`);
    }
  }
  const timeoutRaw = (env.PRODUCT_PROXY_TIMEOUT_MS ?? '').trim();
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (timeoutRaw !== '') {
    if (!/^\d+$/.test(timeoutRaw) || Number(timeoutRaw) < 1) {
      throw new Error(
        `PRODUCT_PROXY_TIMEOUT_MS must be a positive integer (got '${timeoutRaw}')`,
      );
    }
    timeoutMs = Number(timeoutRaw);
  }
  return { methods, timeoutMs };
}

/** The project id in `/apps/<projectId>/...`, or null when the prefix is not one this proxy serves. */
function projectOf(path: string): string | null {
  const match = /^\/apps\/([^/]+)(\/.*)?$/.exec(path);
  return match === null ? null : decodeURIComponent(match[1] ?? '');
}

/**
 * The target path on the product's own server: `/apps/x/a/b` → `/a/b`, `/apps/x/` → `/`.
 *
 * The prefix is always stripped, because a product knows nothing about where it is mounted, and the
 * trailing empty segment becomes `/` rather than `''` so a product's root handler is what answers a bare
 * `/apps/<id>/`.
 */
function targetPathOf(path: string): string {
  const match = /^\/apps\/[^/]+(\/.*)?$/.exec(path);
  const rest = match?.[1] ?? '';
  return rest === '' ? '/' : rest;
}

/**
 * Rewrites a header the product set so it cannot point the browser out of the `/apps/<id>/` prefix. A
 * relative `Location` is left alone — it already resolves under the prefix — and an absolute one loses its
 * origin, which is the only way a redirect issued by an app served at `127.0.0.1:<random port>` is
 * reachable at all through the console's origin.
 */
export function rewriteLocation(location: string, projectId: string): string {
  const prefix = `/apps/${encodeURIComponent(projectId)}`;
  if (location.startsWith('/')) {
    return location.startsWith(`${prefix}/`) || location === prefix ? location : `${prefix}${location}`;
  }
  try {
    const parsed = new URL(location);
    const path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    return `${prefix}${path.startsWith('/') ? '' : '/'}${path}`;
  } catch {
    // Not a URL and not root-relative: a bare relative path, which the browser resolves under the prefix.
    return location;
  }
}

/** Hop-by-hop headers, which RFC 9110 forbids forwarding through a proxy. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  // The API's own authentication is the proxy's, not the product's — forwarding it hands a generated app
  // the operator's control-plane token, which would let it act as the operator.
  'authorization',
  'cookie',
]);

/**
 * The proxy for deployed products, mounted at `/apps/<projectId>/`.
 *
 * **What it is.** One origin for the console and every product it deploys: the console embeds
 * `/apps/<id>/`, the proxy resolves the id to the loopback port the deployment recorded, and the product's
 * own response comes back under the same prefix. No CORS, no second published port, and a `Location` the
 * product sends cannot escape the prefix.
 *
 * **What it refuses.** A project with no `succeeded` deployment is `404` — the proxy has no port to guess
 * and does not guess one. A deployment whose recorded port no longer answers is `502` with the reason, not
 * a stale 200. A product that does not answer within `timeoutMs` is `504`.
 *
 * **What it will not do.** It does not forward a write by default (`PRODUCT_PROXY_METHODS`, `GET,HEAD`),
 * because a generated product inherits none of this repository's trust: it is model-written code, and
 * letting it mutate through the operator's console is a decision for an operator to opt into, not a
 * default. It never forwards the operator's bearer token or cookies, for the same reason.
 */
export function registerAppsProxy(app: Hono, options: AppsProxyOptions): void {
  const methods = new Set(
    (options.methods ?? DEFAULT_METHODS)
      .split(',')
      .map((entry) => entry.trim().toUpperCase())
      .filter((entry) => entry !== ''),
  );
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  app.all('/apps/*', async (c) => proxy(c, options.products, methods, timeoutMs));
}

async function proxy(
  c: Context,
  products: ProductLocator,
  methods: ReadonlySet<string>,
  timeoutMs: number,
): Promise<Response> {
  const projectId = projectOf(c.req.path);
  if (projectId === null || projectId === '') {
    return c.json({ error: 'not found' }, 404);
  }
  const method = c.req.method.toUpperCase();
  if (!methods.has(method)) {
    return c.json(
      {
        error: `method ${method} is not proxied to a product`,
        allowed: [...methods].join(','),
        note: 'a product is served read-only by default; PRODUCT_PROXY_METHODS opts into more',
      },
      405,
    );
  }

  const located = await products.locate(projectId);
  if (located === null) {
    // No live deployment: not "down", and never a guess at a port. The console shows the deploy state.
    return c.json(
      {
        error: `no succeeded deployment is serving product '${projectId}'`,
        note: 'deploy a run of this product to staging, then open it again',
      },
      404,
    );
  }

  const target = `http://127.0.0.1:${String(located.port)}${targetPathOf(c.req.path)}${new URL(c.req.url).search}`;
  const headers = new Headers();
  for (const [name, value] of Object.entries(c.req.header())) {
    if (value !== undefined && !HOP_BY_HOP.has(name.toLowerCase())) {
      headers.set(name, value);
    }
  }
  // A product is asked for a plain origin-form request: it may have no idea what host it is behind.
  headers.set('host', `127.0.0.1:${String(located.port)}`);

  const hasBody = method !== 'GET' && method !== 'HEAD';
  const body = hasBody ? await c.req.arrayBuffer() : undefined;

  let response: Response;
  try {
    response = await fetch(target, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      // A redirect is passed to the browser rewritten, not followed: following it here would hide the
      // product's intent and could land the request outside the prefix.
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'unknown error';
    // The deployment record says succeeded but the port does not answer. That is a 502 — the upstream is
    // unreachable — and not a 404, which would claim no deployment exists.
    return c.json(
      {
        error: `deployment ${located.deploymentId} of '${projectId}' did not answer on port ${String(located.port)}`,
        detail: reason,
      },
      502,
    );
  }

  const out = new Headers();
  for (const [name, value] of response.headers) {
    if (HOP_BY_HOP.has(name.toLowerCase())) {
      continue;
    }
    out.set(name, name.toLowerCase() === 'location' ? rewriteLocation(value, projectId) : value);
  }
  // The product's own framing is not the proxy's: the body is streamed as the fetch produced it.
  out.delete('content-length');
  return new Response(response.body, { status: response.status, headers: out });
}
