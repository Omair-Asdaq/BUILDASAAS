import { createEgressProxy } from './egress-proxy.js';

/**
 * The egress proxy as a process (the `egress-proxy` service in `docker-compose.yml`). Configured by
 * `EGRESS_ALLOWLIST` (comma-separated hosts) and `EGRESS_PROXY_PORT` (default 3128); every decision is
 * written to stdout as one JSON line.
 */
const allowlist = (process.env.EGRESS_ALLOWLIST ?? '')
  .split(',')
  .map((host) => host.trim())
  .filter((host) => host !== '');
const port = Number(process.env.EGRESS_PROXY_PORT ?? '3128');
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  console.error(
    `egress proxy: EGRESS_PROXY_PORT must be a port number (got '${String(process.env.EGRESS_PROXY_PORT)}')`,
  );
  process.exit(1);
}

const server = createEgressProxy({
  allowlist,
  log: (decision) => console.log(JSON.stringify(decision)),
});
server.listen(port, '0.0.0.0', () => {
  console.log(
    allowlist.length === 0
      ? `egress proxy on :${String(port)} — no hosts allowlisted, every request is refused`
      : `egress proxy on :${String(port)} — allowing ${allowlist.join(', ')}`,
  );
});
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2_000).unref();
  });
}
