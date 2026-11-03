import { serve } from '@hono/node-server';
import { expect, it } from 'vitest';

import { createApp } from './app.js';
import { InMemoryControlPlane } from './fakes.js';

it('authenticates and resumes the event stream over a real HTTP socket', async () => {
  const token = 'a-test-token-that-is-long-enough';
  const plane = new InMemoryControlPlane();
  await plane.append({ actor: 'system', type: 'first', payload: {} });
  await plane.append({ actor: 'system', type: 'second', payload: {} });
  const app = createApp(plane.deps(), { token, operator: 'operator', operatorRoles: [], corsOrigin: null, streamPollMs: 100 });
  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('server did not bind a TCP port');
  const base = `http://127.0.0.1:${address.port}`;
  const controller = new AbortController();
  try {
    expect((await fetch(`${base}/api/stream?token=${token}&since=invalid`)).status).toBe(401);
    const response = await fetch(`${base}/api/stream`, {
      headers: { Authorization: `Bearer ${token}`, 'Last-Event-ID': '1' },
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/text\/event-stream/);
    const reader = response.body!.getReader();
    let received = '';
    while (!received.includes('id: 2')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      const bytes: unknown = chunk.value;
      received += new TextDecoder().decode(bytes as Uint8Array);
    }
    expect(received).toContain('event: ready');
    expect(received).toContain('id: 2');
    expect(received).not.toMatch(/event: event\ndata: [^\n]*\nid: 1\n/);
    controller.abort();
    await reader.cancel().catch(() => undefined);
  } finally {
    controller.abort();
    if ('closeAllConnections' in server) server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}, 15_000);
import { once } from 'node:events';

