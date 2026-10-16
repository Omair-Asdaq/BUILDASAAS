import { createServer } from 'node:http';

export interface ServerOptions {
  /** Where every expense is kept (JSON), so a new server over the same file sees the same state. */
  dataFile?: string;
}

export function create(_options: ServerOptions = {}): ReturnType<typeof createServer> {
  return createServer((_request, response) => {
    response.writeHead(501);
    response.end();
  });
}
