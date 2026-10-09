import { createServer } from 'node:http';

export function create(): ReturnType<typeof createServer> {
  return createServer((_request, response) => {
    response.writeHead(501);
    response.end();
  });
}
