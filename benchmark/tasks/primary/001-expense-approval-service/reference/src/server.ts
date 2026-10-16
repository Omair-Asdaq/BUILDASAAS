import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, join } from 'node:path';

// The known-good implementation, used only by the discriminating-corpus gate to prove the hidden suite
// can be satisfied. Never copied into an agent's workspace.

export interface ServerOptions {
  /** Where every expense is kept (JSON), so a new server over the same file sees the same state. */
  dataFile?: string;
}

type State = 'pending' | 'approved' | 'rejected';

interface Expense {
  id: string;
  state: State;
  amount: number;
  currency: string;
  submittedBy: string;
  note: string;
}

function load(file: string): Expense[] {
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Expense[]) : [];
}

function save(file: string, expenses: readonly Expense[]): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(expenses), 'utf8');
}

function send(response: ServerResponse, status: number, body?: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(body === undefined ? '' : JSON.stringify(body));
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function create(options: ServerOptions = {}): ReturnType<typeof createServer> {
  const file = options.dataFile ?? join(process.cwd(), 'data', 'expenses.json');

  return createServer((request, response) => {
    void (async () => {
      const url = request.url ?? '/';
      const expenses = load(file);

      if (request.method === 'POST' && url === '/expenses') {
        const body = await readJson(request);
        const amount = body?.amount;
        if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
          send(response, 400, { error: 'amount must be a positive number' });
          return;
        }
        const id = String(expenses.reduce((max, entry) => Math.max(max, Number(entry.id)), 0) + 1);
        expenses.push({
          id,
          state: 'pending',
          amount,
          currency: String(body?.currency ?? ''),
          submittedBy: String(body?.submittedBy ?? ''),
          note: String(body?.note ?? ''),
        });
        save(file, expenses);
        send(response, 201, { id, state: 'pending' });
        return;
      }

      const read = /^\/expenses\/([^/]+)$/.exec(url);
      if (request.method === 'GET' && read !== null) {
        const found = expenses.find((entry) => entry.id === read[1]);
        if (found === undefined) {
          send(response, 404, { error: 'not found' });
          return;
        }
        send(response, 200, { id: found.id, state: found.state, amount: found.amount, currency: found.currency });
        return;
      }

      const decide = /^\/approvals\/([^/]+)$/.exec(url);
      if (request.method === 'POST' && decide !== null) {
        const body = await readJson(request);
        const found = expenses.find((entry) => entry.id === decide[1]);
        if (found === undefined) {
          send(response, 404, { error: 'not found' });
          return;
        }
        if (body?.decision !== 'approve' && body?.decision !== 'reject') {
          send(response, 400, { error: 'decision must be approve or reject' });
          return;
        }
        if (found.state !== 'pending') {
          send(response, 409, { error: `already ${found.state}` });
          return;
        }
        found.state = body.decision === 'approve' ? 'approved' : 'rejected';
        save(file, expenses);
        send(response, 200, { id: found.id, state: found.state });
        return;
      }

      send(response, 404, { error: 'no route' });
    })();
  });
}
