import http from 'node:http';
import fs from 'node:fs';

// Resolve ./config.json relative to this module (no node:url / node:path needed).
const configUrl = new URL('./config.json', import.meta.url);

let config;
try {
  config = JSON.parse(fs.readFileSync(configUrl, 'utf8'));
} catch (err) {
  console.error('Failed to load ./config.json:', err.message);
  process.exit(1);
}

const port = Number(config.port);
const message = String(config.message ?? '');

if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error('Invalid "port" in config.json:', config.port);
  process.exit(1);
}

const server = http.createServer((req, res) => {
  const rawUrl = req.url || '/';
  const path = rawUrl.split('?')[0].split('#')[0];

  if (req.method === 'GET' && path === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('ok');
    return;
  }

  // Every other path returns the configured product message.
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(message);
});

server.on('error', (err) => {
  console.error('Server error:', err.message);
  process.exit(1);
});

server.listen(port, '0.0.0.0', () => {
  console.log(`Invoice API listening on http://0.0.0.0:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
