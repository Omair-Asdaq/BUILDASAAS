import http from 'node:http';
import fs from 'node:fs';

const configPath = new URL('./config.json', import.meta.url);
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));

const port = Number(config.port);
const message = String(config.message ?? '');

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('config.json must contain a valid "port" between 1 and 65535');
}

const HOST = '127.0.0.1';

const server = http.createServer((req, res) => {
  const pathname = (req.url || '/').split('?')[0];

  if (req.method === 'GET' && pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('ok');
    return;
  }

  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(message);
});

server.listen(port, HOST, () => {
  console.log('Invoice API listening on http://' + HOST + ':' + port);
});

const shutdown = () => {
  server.close(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
