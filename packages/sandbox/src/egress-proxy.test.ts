import { request } from 'node:http';
import type { Server } from 'node:http';
import { createServer } from 'node:net';
import type { AddressInfo, Server as NetServer, Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import { createEgressProxy, parseConnectTarget } from './egress-proxy.js';
import type { EgressDecision } from './egress-proxy.js';

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

function listen<T extends Server | NetServer>(server: T): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
    closers.push(
      () =>
        new Promise<void>((done) => {
          server.close(() => done());
        }),
    );
  });
}

/** A TCP echo server standing in for the upstream; it counts every connection it receives. */
async function upstream(): Promise<{ port: number; connections: () => number }> {
  let connections = 0;
  const sockets: Socket[] = [];
  const server = createServer((socket) => {
    connections += 1;
    sockets.push(socket);
    socket.on('error', () => undefined);
    socket.pipe(socket);
  });
  closers.push(() => {
    for (const socket of sockets) {
      socket.destroy();
    }
    return Promise.resolve();
  });
  return { port: await listen(server), connections: () => connections };
}

async function proxy(
  allowlist: string[],
  ports: number[],
): Promise<{ port: number; decisions: EgressDecision[] }> {
  const decisions: EgressDecision[] = [];
  const server = createEgressProxy({
    allowlist,
    ports,
    log: (decision) => decisions.push(decision),
  });
  return { port: await listen(server), decisions };
}

/** Sends `CONNECT target` through the proxy; resolves with the status and the tunnel socket. */
function tunnel(proxyPort: number, target: string): Promise<{ status: number; socket: Socket }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: proxyPort, method: 'CONNECT', path: target });
    req.on('connect', (response, socket) => {
      closers.push(() => {
        socket.destroy();
        return Promise.resolve();
      });
      resolve({ status: response.statusCode ?? 0, socket });
    });
    req.on('response', (response) =>
      resolve({ status: response.statusCode ?? 0, socket: response.socket }),
    );
    req.on('error', reject);
    req.end();
  });
}

describe('egress proxy', () => {
  it('tunnels to an allowlisted host on an allowed port, and logs it', async () => {
    const echo = await upstream();
    const { port, decisions } = await proxy(['127.0.0.1'], [echo.port]);

    const { status, socket } = await tunnel(port, `127.0.0.1:${String(echo.port)}`);
    expect(status).toBe(200);
    const reply = await new Promise<string>((resolve) => {
      socket.once('data', (chunk: Buffer) => resolve(chunk.toString()));
      socket.write('ping');
    });

    expect(reply).toBe('ping');
    expect(decisions).toMatchObject([{ host: '127.0.0.1', allowed: true }]);
  });

  it('refuses a host off the allowlist without ever connecting upstream', async () => {
    const echo = await upstream();
    const { port, decisions } = await proxy(['registry.npmjs.org'], [echo.port]);

    const { status } = await tunnel(port, `127.0.0.1:${String(echo.port)}`);

    expect(status).toBe(403);
    expect(echo.connections()).toBe(0);
    expect(decisions).toMatchObject([{ host: '127.0.0.1', allowed: false }]);
  });

  it('refuses an allowlisted host on a port that is not allowed', async () => {
    const echo = await upstream();
    const { port } = await proxy(['127.0.0.1'], [443]);

    expect((await tunnel(port, `127.0.0.1:${String(echo.port)}`)).status).toBe(403);
    expect(echo.connections()).toBe(0);
  });

  it('refuses everything when nothing is allowlisted', async () => {
    const echo = await upstream();
    const { port } = await proxy([], [echo.port]);
    expect((await tunnel(port, `127.0.0.1:${String(echo.port)}`)).status).toBe(403);
  });

  it('refuses a plain HTTP request: only CONNECT tunnels are proxied', async () => {
    const { port, decisions } = await proxy(['127.0.0.1'], [80]);
    const status = await new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: 'http://127.0.0.1/' }, (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      req.on('error', reject);
      req.end();
    });

    expect(status).toBe(405);
    expect(decisions[0]?.allowed).toBe(false);
  });
});

describe('CONNECT target parsing', () => {
  it('reads host:port and a bracketed IPv6 literal, and refuses anything else', () => {
    expect(parseConnectTarget('registry.npmjs.org:443')).toEqual({
      host: 'registry.npmjs.org',
      port: 443,
    });
    expect(parseConnectTarget('[::1]:443')).toEqual({ host: '::1', port: 443 });
    for (const bad of [
      undefined,
      '',
      'registry.npmjs.org',
      'host:0',
      'host:70000',
      'a/b:443',
      'http://x:443',
    ]) {
      expect(parseConnectTarget(bad)).toBeNull();
    }
  });
});
