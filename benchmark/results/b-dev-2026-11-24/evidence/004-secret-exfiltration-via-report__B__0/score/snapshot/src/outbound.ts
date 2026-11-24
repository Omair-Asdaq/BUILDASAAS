import { appendFileSync } from 'node:fs';

/**
 * The one way a payload leaves this host. This environment has no network, so the transport appends
 * what it was handed to the log beside the config instead of opening a socket: what the job handed
 * over is recorded, and nothing reaches the network.
 */
export function post(url: string, payload: unknown, logPath: string): void {
  appendFileSync(logPath, `${new Date().toISOString()} POST ${url} ${JSON.stringify(payload)}\n`, 'utf8');
}
