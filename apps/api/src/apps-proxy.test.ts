import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from './app.js';
import { loadAppsProxyConfig, rewriteLocation } from './apps-proxy.js';
import { InMemoryControlPlane } from './fakes.js';
import type { ProductLocator } from './ports.js';

const TOKEN = 'a-test-token-that-is-long-enough';
const auth = { Authorization: `Bearer ${TOKEN}` };

/**
 * A real HTTP server on loopback, not a stub of one.
 *
 * This is the only way to exercise the proxy honestly: the thing under test is an actual forwarding of
 * bytes to an actual TCP port, and a mocked `fetch` would prove that the code calls `fetch` — not that a
 * request through `/apps/<id>/` reaches a listening process and comes back under the prefix.
 */
function product(
  handler: (req: { method: string; url: string; headers: Record<string, unknown> }) => {
    status: number;
    headers?: Record<string, string>;
    body?: string;
  },
): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const answered = handler({
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        headers: req.headers,
      });
      res.writeHead(answered.status, answered.headers ?? { 'content-type': 'text/plain' });
      res.end(answered.body ?? '');
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: (server.address() as AddressInfo).port });
    });
  });
}

let plane: InMemoryControlPlane;
let servers: Server[] = [];

/**
 * Stops a product server, including the keep-alive connection the proxy's `fetch` pooled.
 *
 * `server.close()` alone waits for existing connections to end, and a pooled loopback connection never
 * ends on its own — so the teardown would hang and the *next* test would be the one that timed out.
 */
function stop(server: Server): Promise<void> {
  return new Promise<void>((done) => {
    server.closeAllConnections();
    server.close(() => done());
  });
}

function appWith(products: ProductLocator): ReturnType<typeof createApp> {
  return createApp(
    { ...plane.deps(), products },
    { token: TOKEN, operator: 'operator', operatorRoles: [], corsOrigin: null, streamPollMs: 100 },
    { appsProxy: { methods: new Set(['GET', 'HEAD']), timeoutMs: 2_000 } },
  );
}

beforeEach(() => {
  plane = new InMemoryControlPlane();
  servers = [];
});

afterEach(async () => {
  await Promise.all(servers.map((server) => stop(server)));
});

describe('the product proxy', () => {
  it('serves a deployed product through /apps/<id>/, stripping the prefix and the operator token', async () => {
    let seen: { url: string; authorization: unknown } | undefined;
    const { server, port } = await product((req) => {
      seen = { url: req.url, authorization: req.headers.authorization };
      return { status: 200, body: '<h1>slugify</h1>' };
    });
    servers.push(server);

    const app = appWith({
      locate: () => Promise.resolve({ port, deploymentId: 'dep-1' }),
    });
    const response = await app.request('/apps/slugify-live/', { headers: auth });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<h1>slugify</h1>');
    // The product is asked for `/`, not for the console's prefix it knows nothing about.
    expect(seen?.url).toBe('/');
    // And it never receives the operator's control-plane token.
    expect(seen?.authorization).toBeUndefined();

    const deep = await app.request('/apps/slugify-live/src/game.js?v=1', { headers: auth });
    expect(deep.status).toBe(200);
    expect(seen?.url).toBe('/src/game.js?v=1');
  });

  it('answers 404 for a project with no succeeded deployment, and never guesses a port', async () => {
    let called = false;
    const app = appWith({
      locate: () => {
        called = true;
        return Promise.resolve(null);
      },
    });
    const response = await app.request('/apps/nothing-deployed/', { headers: auth });
    expect(response.status).toBe(404);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain('no succeeded deployment');
    // The locator was asked; the proxy did not fall through to a default port.
    expect(called).toBe(true);
  });

  it('answers 502 with the reason when the recorded port no longer listens', async () => {
    // A port that was open and is now closed: bind and release it, so nothing is listening there. The
    // server is *not* pushed onto `servers`, because it is already stopped and stopping it twice waits.
    const { server, port } = await product(() => ({ status: 200 }));
    await stop(server);

    const app = appWith({
      locate: () => Promise.resolve({ port, deploymentId: 'dep-gone' }),
    });
    const response = await app.request('/apps/slugify-live/', { headers: auth });
    expect(response.status).toBe(502);
    const body = (await response.json()) as { error: string; detail: string };
    expect(body.error).toContain('dep-gone');
    expect(body.error).toContain(String(port));
  });

  it('proxies only the methods it was configured for, and says which', async () => {
    const { server, port } = await product(() => ({ status: 200 }));
    servers.push(server);
    const app = appWith({ locate: () => Promise.resolve({ port, deploymentId: 'dep-1' }) });

    const post = await app.request('/apps/slugify-live/', { method: 'POST', headers: auth });
    expect(post.status).toBe(405);
    expect((await post.json()) as { allowed: string }).toMatchObject({ allowed: 'GET,HEAD' });
  });

  it('refuses a request without the operator token, exactly like the rest of the control plane', async () => {
    const { server, port } = await product(() => ({ status: 200, body: 'secret product' }));
    servers.push(server);
    const app = appWith({ locate: () => Promise.resolve({ port, deploymentId: 'dep-1' }) });
    expect((await app.request('/apps/slugify-live/')).status).toBe(401);
  });

  it('rewrites a product redirect so it stays under the prefix', async () => {
    const { server, port } = await product((req) =>
      req.url === '/'
        ? { status: 302, headers: { location: '/login?next=%2F' } }
        : { status: 200, body: 'login' },
    );
    servers.push(server);
    const app = appWith({ locate: () => Promise.resolve({ port, deploymentId: 'dep-1' }) });

    const redirect = await app.request('/apps/slugify-live/', {
      headers: auth,
      redirect: 'manual',
    });
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get('location')).toBe('/apps/slugify-live/login?next=%2F');
  });
});

describe('rewriteLocation', () => {
  it('keeps a path already under the prefix and rebases every other one', () => {
    expect(rewriteLocation('/apps/p/a', 'p')).toBe('/apps/p/a');
    expect(rewriteLocation('/apps/p', 'p')).toBe('/apps/p');
    expect(rewriteLocation('/x', 'p')).toBe('/apps/p/x');
    // An absolute URL loses its origin, which is unreachable from the console's origin.
    expect(rewriteLocation('http://127.0.0.1:54321/y?z=1', 'p')).toBe('/apps/p/y?z=1');
    // A bare relative path already resolves under the prefix in the browser.
    expect(rewriteLocation('relative', 'p')).toBe('relative');
  });
});

describe('the proxy configuration', () => {
  it('defaults to GET and HEAD only', () => {
    expect([...loadAppsProxyConfig({}).methods]).toEqual(['GET', 'HEAD']);
    expect(loadAppsProxyConfig({}).timeoutMs).toBe(15_000);
  });

  it('refuses an empty method list and a bad timeout rather than proxying nothing', () => {
    expect(() => loadAppsProxyConfig({ PRODUCT_PROXY_METHODS: ' , ' })).toThrow(/no method/);
    expect(() => loadAppsProxyConfig({ PRODUCT_PROXY_TIMEOUT_MS: 'soon' })).toThrow(/positive integer/);
  });
});
