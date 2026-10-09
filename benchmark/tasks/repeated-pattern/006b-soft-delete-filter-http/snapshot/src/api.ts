export interface Stored {
  id: string;
  value: string;
  deletedAt: string | null;
}

export const stored: Stored[] = [
  { id: 'a', value: 'live', deletedAt: null },
  { id: 'b', value: 'gone', deletedAt: '2026-01-01T00:00:00.000Z' },
];

export function handle(method: string, path: string): { status: number; body?: Stored } {
  const id = path.startsWith('/records/') ? path.slice('/records/'.length) : null;
  if (method === 'GET' && id !== null) {
    const row = stored.find((entry) => entry.id === id);
    return row === undefined ? { status: 404 } : { status: 200, body: row };
  }
  if (method === 'GET') {
    return { status: 200, body: undefined };
  }
  return { status: 405 };
}
