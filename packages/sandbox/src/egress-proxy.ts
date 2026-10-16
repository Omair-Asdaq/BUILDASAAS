import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { connect } from 'node:net';
import type { Socket } from 'node:net';

import { isEgressAllowed } from './types.js';

/** One allow/deny decision, emitted for every request the proxy sees — the egress audit trail. */
export interface EgressDecision {
  at: string;
  host: string;
  port: number | null;
  allowed: boolean;
  reason: string;
}

export interface EgressProxyOptions {
  /** Hosts a tunnel may be opened to. Empty means every request is refused. */
  allowlist: readonly string[];
  /** Ports a tunnel may be opened to; HTTPS only by default. */
  ports?: readonly number[];
  log?: (decision: EgressDecision) => void;
  now?: () => string;
}

/**
 * The `host:port` of a CONNECT request, or `null` when it is not one. A bracketed IPv6 literal keeps
 * its brackets off the host; anything without an explicit, valid port is refused rather than guessed.
 */
export function parseConnectTarget(
  target: string | undefined,
): { host: string; port: number } | null {
  const match = /^(?:\[([^\]]+)\]|([^:[\]/\s]+)):(\d{1,5})$/.exec(target ?? '');
  if (match === null) {
    return null;
  }
  const port = Number(match[3]);
  const host = match[1] ?? match[2] ?? '';
  return host === '' || port < 1 || port > 65_535 ? null : { host, port };
}

/**
 * The allowlisting forward proxy that fronts the sandbox's internal egress network (ADR 0005). It is
 * the **only** way out of that network — containers on it have no route of their own — so it is where
 * the allowlist is enforced, not merely recorded.
 *
 * It tunnels HTTPS (`CONNECT host:port`) to an allowlisted host on an allowed port and nothing else:
 * a plain HTTP request is refused, and a refused tunnel never opens an upstream connection. Every
 * decision is logged, allowed or not, so what a sandbox reached — and tried to reach — is on record.
 */
export function createEgressProxy(options: EgressProxyOptions): Server {
  const ports = options.ports ?? [443];
  const now = options.now ?? ((): string => new Date().toISOString());
  const log = (host: string, port: number | null, allowed: boolean, reason: string): void => {
    options.log?.({ at: now(), host, port, allowed, reason });
  };

  const server = createServer((request, response) => {
    log(
      request.headers.host ?? '',
      null,
      false,
      `plain ${request.method ?? 'HTTP'} refused: only CONNECT tunnels are proxied`,
    );
    response.writeHead(405, { 'Content-Type': 'text/plain', Connection: 'close' });
    response.end('egress proxy: only HTTPS (CONNECT) tunnels to allowlisted hosts are proxied\n');
  });

  server.on('connect', (request, client: Socket, head: Buffer) => {
    const refuse = (host: string, port: number | null, reason: string): void => {
      log(host, port, false, reason);
      client.end(
        'HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n' +
          `${reason}\n`,
      );
    };
    client.on('error', () => client.destroy());

    const target = parseConnectTarget(request.url);
    if (target === null) {
      refuse(request.url ?? '', null, 'malformed CONNECT target');
      return;
    }
    if (!isEgressAllowed(target.host, options.allowlist)) {
      refuse(target.host, target.port, `host '${target.host}' is not on the egress allowlist`);
      return;
    }
    if (!ports.includes(target.port)) {
      refuse(target.host, target.port, `port ${String(target.port)} is not an allowed egress port`);
      return;
    }

    const upstream = connect(target.port, target.host);
    let established = false;
    upstream.on('connect', () => {
      established = true;
      log(target.host, target.port, true, 'tunnel opened');
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) {
        upstream.write(head);
      }
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on('error', (error) => {
      if (!established) {
        log(target.host, target.port, false, `upstream unreachable: ${error.message}`);
        client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
      } else {
        client.destroy();
      }
    });
    client.on('close', () => upstream.destroy());
  });

  return server;
}
