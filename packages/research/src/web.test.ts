import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { describe, expect, it } from 'vitest';

import {
  HttpSourceFetcher,
  PoliteFetcher,
  htmlToText,
  robotsAllows,
  robotsCrawlDelay,
} from './web.js';
import type { WebFetcher } from './ports.js';
import type { WebFetchResult } from './types.js';

/** A scripted `fetch`: answers by URL and records every URL it was asked for. */
function scripted(pages: Record<string, () => Response>): {
  fetchImpl: typeof fetch;
  asked: string[];
} {
  const asked: string[] = [];
  const fetchImpl = ((input: string | URL) => {
    const url = input.toString();
    asked.push(url);
    const page = pages[url];
    return Promise.resolve(page === undefined ? new Response('missing', { status: 404 }) : page());
  }) as typeof fetch;
  return { fetchImpl, asked };
}

const publicDns = (): Promise<string[]> => Promise.resolve(['93.184.216.34']);

describe('the research web fetcher', () => {
  it('passes a guarded dispatcher to each HTTP request', async () => {
    let configured = false;
    const fetchImpl: typeof fetch = (_input, init) => {
      configured = typeof (init as RequestInit & { dispatcher?: unknown } | undefined)?.dispatcher === 'object';
      return Promise.resolve(new Response('fixture', { headers: { 'content-type': 'text/plain' } }));
    };
    const result = await new HttpSourceFetcher({ fetchImpl, resolve: publicDns }).fetch('https://example.com/a');
    expect(result.ok).toBe(true);
    expect(configured).toBe(true);
  });

  it('blocks DNS rebinding before a socket reaches a loopback fixture', async () => {
    let connections = 0;
    let lookups = 0;
    const server = createServer((_request, response) => response.end('fixture'));
    server.on('connection', () => { connections++; });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const fetcher = new HttpSourceFetcher({
        timeoutMs: 3000,
        resolve: () => Promise.resolve(++lookups === 1 ? ['93.184.216.34'] : ['127.0.0.1']),
      });
      const result = await fetcher.fetch(`https://public.example:${String(port)}/`);
      expect(result.ok).toBe(false);
      expect(lookups).toBe(2);
      expect(connections).toBe(0);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 10_000);

  it('reads a real loopback response through the default guarded client when explicitly enabled', async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end('fixture response');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const result = await new HttpSourceFetcher({ guard: { allowInsecureLocalhost: true }, timeoutMs: 3000 })
        .fetch(`http://127.0.0.1:${String(port)}/`);
      expect(result).toMatchObject({ ok: true, status: 200, body: 'fixture response' });
      const bounded = await new HttpSourceFetcher({ guard: { allowInsecureLocalhost: true }, timeoutMs: 3000, maxBytes: 5 })
        .fetch(`http://127.0.0.1:${String(port)}/`);
      expect(bounded).toMatchObject({ ok: true, body: 'fixtu\n[truncated at 5 bytes]' });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 10_000);

  it('propagates a policy change while the socket DNS lookup is in flight', async () => {
    let lookups = 0;
    const fetcher = new HttpSourceFetcher({
      timeoutMs: 3000,
      resolve: () => { lookups++; return Promise.resolve(['93.184.216.34']); },
    });
    await expect(fetcher.fetch('https://public.example/', { beforeRequest: () => {
      if (lookups >= 2) throw new Error('fixture policy changed at connection');
    } })).rejects.toThrow('fixture policy changed at connection');
    expect(lookups).toBe(2);
  }, 10_000);

  it('rechecks policy after DNS and stops before HTTP if it changed', async () => {
    let blocked = false;
    const { fetchImpl, asked } = scripted({});
    const fetcher = new HttpSourceFetcher({ fetchImpl, resolve: () => { blocked = true; return publicDns(); } });
    await expect(fetcher.fetch('https://example.com/a', { beforeRequest: () => {
      if (blocked) throw new Error('fixture policy changed');
    } })).rejects.toThrow('fixture policy changed');
    expect(asked).toEqual([]);
  });

  it('re-validates every redirect hop, so a public page cannot bounce it to the metadata service', async () => {
    const { fetchImpl, asked } = scripted({
      'https://example.com/a': () =>
        new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data' },
        }),
    });
    const result = await new HttpSourceFetcher({ fetchImpl, resolve: publicDns }).fetch(
      'https://example.com/a',
    );

    expect(result.ok).toBe(false);
    expect(result.body).toMatch(/outbound request blocked/);
    expect(asked).toEqual(['https://example.com/a']);
  });

  it('follows a redirect to another public page', async () => {
    const { fetchImpl } = scripted({
      'https://example.com/a': () =>
        new Response(null, { status: 301, headers: { location: '/b' } }),
      'https://example.com/b': () =>
        new Response('hello', { headers: { 'content-type': 'text/plain' } }),
    });
    const result = await new HttpSourceFetcher({ fetchImpl, resolve: publicDns }).fetch(
      'https://example.com/a',
    );
    expect(result).toMatchObject({ ok: true, body: 'hello' });
  });

  it('refuses a name that resolves to a private address, before any request', async () => {
    const { fetchImpl, asked } = scripted({});
    const result = await new HttpSourceFetcher({
      fetchImpl,
      resolve: () => Promise.resolve(['93.184.216.34', '10.0.0.5']),
    }).fetch('https://innocent.example/');

    expect(result.body).toMatch(/resolves to a private address \(10\.0\.0\.5\)/);
    expect(asked).toHaveLength(0);
  });

  it('reads only text, and only up to the byte bound', async () => {
    const { fetchImpl } = scripted({
      'https://example.com/bin': () =>
        new Response('x', { headers: { 'content-type': 'application/octet-stream' } }),
      'https://example.com/big': () =>
        new Response('a'.repeat(5_000), { headers: { 'content-type': 'text/html' } }),
    });
    const fetcher = new HttpSourceFetcher({ fetchImpl, resolve: publicDns, maxBytes: 1_000 });

    expect((await fetcher.fetch('https://example.com/bin')).body).toMatch(/is not text/);
    const big = await fetcher.fetch('https://example.com/big');
    expect(big.body.startsWith('a'.repeat(1_000))).toBe(true);
    expect(big.body).toContain('[truncated at 1000 bytes]');
  });
});

describe('robots.txt', () => {
  const robots = [
    'User-agent: *',
    'Disallow: /private',
    'Allow: /private/ok',
    '',
    'User-agent: other',
    'Disallow: /',
  ].join('\n');

  it('honours the * group, longest match first, with Allow winning a tie', () => {
    expect(robotsAllows(robots, '/public')).toBe(true);
    expect(robotsAllows(robots, '/private/secret')).toBe(false);
    expect(robotsAllows(robots, '/private/ok/page')).toBe(true);
  });

  it('prefers a group that names this agent', () => {
    expect(
      robotsAllows('User-agent: buildasaas-research\nDisallow: /\n\nUser-agent: *\nAllow: /', '/x'),
    ).toBe(false);
  });

  it('reads the Crawl-delay of the group that applies', () => {
    expect(robotsCrawlDelay('User-agent: *\nDisallow: /x?\nCrawl-delay: 30')).toBe(30);
    expect(robotsCrawlDelay('User-agent: *\nDisallow: /')).toBeUndefined();
  });

  it('allows everything when there are no rules', () => {
    expect(robotsAllows('', '/anything')).toBe(true);
  });
});

describe('the polite fetcher', () => {
  it('does not cache a robots request rejected by its caller policy', async () => {
    const requests: string[] = [];
    const web: WebFetcher = { fetch: async (url, options) => {
      await options?.beforeRequest?.(url);
      requests.push(url);
      return { ok: true, status: 200, contentType: 'text/plain', body: '' };
    } };
    const polite = new PoliteFetcher(web, { delayMs: 0 });
    await expect(polite.fetch('https://site.example/a', { beforeRequest: () => { throw new Error('denied'); } }))
      .rejects.toThrow('denied');
    await expect(polite.fetch('https://site.example/a', { beforeRequest: () => undefined })).resolves.toMatchObject({ ok: true });
    expect(requests).toEqual(['https://site.example/robots.txt', 'https://site.example/a']);
  });

  function inner(pages: Record<string, WebFetchResult>): WebFetcher & { asked: string[] } {
    const asked: string[] = [];
    return {
      asked,
      fetch: (url) => {
        asked.push(url);
        return Promise.resolve(pages[url] ?? { ok: false, status: 404, contentType: '', body: '' });
      },
    };
  }
  const page = (body: string, contentType = 'text/html'): WebFetchResult => ({
    ok: true,
    status: 200,
    contentType,
    body,
  });

  it('never fetches a path robots.txt disallows, and turns HTML into text', async () => {
    const web = inner({
      'https://site.example/robots.txt': page('User-agent: *\nDisallow: /admin', 'text/plain'),
      'https://site.example/blog': page(
        '<h1>Pain</h1><p>Invoicing is slow &amp; manual</p><script>x()</script>',
      ),
    });
    const polite = new PoliteFetcher(web, { sleep: () => Promise.resolve() });

    expect((await polite.fetch('https://site.example/admin/users')).body).toMatch(/disallows/);
    const blog = await polite.fetch('https://site.example/blog');

    expect(blog.body).toBe('Pain\nInvoicing is slow & manual');
    expect(web.asked).toEqual(['https://site.example/robots.txt', 'https://site.example/blog']);
  });

  it('reads nothing from a host whose robots.txt answers 403', async () => {
    const web = inner({
      'https://closed.example/robots.txt': { ok: false, status: 403, contentType: '', body: '' },
    });
    const result = await new PoliteFetcher(web, { sleep: () => Promise.resolve() }).fetch(
      'https://closed.example/x',
    );
    expect(result.ok).toBe(false);
    expect(web.asked).toEqual(['https://closed.example/robots.txt']);
  });

  it('waits between two requests to one host', async () => {
    const waits: number[] = [];
    let clock = 0;
    const web = inner({ 'https://site.example/robots.txt': page('', 'text/plain') });
    const polite = new PoliteFetcher(web, {
      delayMs: 1_000,
      now: () => clock,
      sleep: (ms) => {
        waits.push(ms);
        clock += ms;
        return Promise.resolve();
      },
    });
    await polite.fetch('https://site.example/a');
    expect(waits).toEqual([1_000]); // robots.txt, then the page one second later
  });

  it('keeps the pace a site asks for in Crawl-delay', async () => {
    const waits: number[] = [];
    let clock = 0;
    const web = inner({
      'https://slow.example/robots.txt': page('User-agent: *\nCrawl-delay: 30', 'text/plain'),
    });
    const polite = new PoliteFetcher(web, {
      now: () => clock,
      sleep: (ms) => {
        waits.push(ms);
        clock += ms;
        return Promise.resolve();
      },
    });
    await polite.fetch('https://slow.example/a');
    await polite.fetch('https://slow.example/b');
    expect(waits).toEqual([30_000, 30_000]);
  });
});

describe('html to text', () => {
  it('drops scripts, styles and comments, keeps block breaks and decodes entities', () => {
    expect(
      htmlToText(
        '<style>p{}</style><p>A&nbsp;&lt;b&gt; &#39;q&#39; &#x41;</p><!-- c --><div>B</div><br>C',
      ),
    ).toBe("A <b> 'q' A\nB\nC");
  });
});
