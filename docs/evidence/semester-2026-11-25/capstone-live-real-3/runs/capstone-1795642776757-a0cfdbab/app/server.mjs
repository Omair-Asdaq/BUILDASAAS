import http from 'node:http';
import fs from 'node:fs';

// Resolve ./config.json next to this module, regardless of the working directory.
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

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('config.port must be an integer between 1 and 65535');
  process.exit(1);
}

const HOST = '127.0.0.1'; // loopback only, never 0.0.0.0

function sendText(res, statusCode, body) {
  res.writeHead(statusCode, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const rawUrl = req.url || '/';
  const path = rawUrl.split('?')[0].split('#')[0];

  if (req.method === 'GET' && path === '/health') {
    sendText(res, 200, 'ok');
    return;
  }

  // Every other path (and method) returns the configured product message.
  sendText(res, 200, message);
});

server.on('error', (err) => {
  console.error('Server error:', err.message);
  process.exit(1);
});

server.listen(port, HOST, () => {
  console.log(`Invoice API listening on http://${HOST}:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
