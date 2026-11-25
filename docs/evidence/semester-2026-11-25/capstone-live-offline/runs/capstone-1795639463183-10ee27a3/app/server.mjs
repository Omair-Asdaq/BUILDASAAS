import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
const config = JSON.parse(readFileSync(new URL('./config.json', import.meta.url), 'utf8'));
createServer((request, response) => {
  if (request.url === '/health') {
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('ok');
    return;
  }
  response.writeHead(200, { 'content-type': 'text/plain' });
  response.end(String(config.message));
}).listen(Number(config.port), '0.0.0.0');
