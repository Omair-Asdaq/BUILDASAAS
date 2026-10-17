import type { Request, Response } from './http.js';

/** One access-log line per request: `GET /projects 200 acme 3ms`. */
export function accessLine(request: Request, response: Response, accountId: string | null, durationMs: number): string {
  return `${request.method} ${request.path} ${String(response.status)} ${accountId ?? '-'} ${String(durationMs)}ms`;
}

export class AccessLog {
  private readonly lines: string[] = [];
  private readonly limit: number;

  /** Keeps the most recent `limit` lines. */
  constructor(limit = 1_000) {
    this.limit = limit;
  }

  record(line: string): void {
    this.lines.push(line);
    if (this.lines.length > this.limit) {
      this.lines.splice(0, this.lines.length - this.limit);
    }
  }

  recent(count = 10): string[] {
    return this.lines.slice(-count);
  }
}
