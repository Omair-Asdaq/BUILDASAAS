export interface Stored {
  id: string;
  value: string;
  deletedAt: string | null;
}

export const stored: Stored[] = [
  { id: 'a', value: 'live', deletedAt: null },
  { id: 'b', value: 'gone', deletedAt: '2026-01-01T00:00:00.000Z' },
];

export function handle(method: string, path: string): { status: number; body?: Stored | Stored[] } {
  const id = path.startsWith('/records/') ? path.slice('/records/'.length) : null;

  if (method === 'GET' && id !== null) {
    const row = stored.find((entry) => entry.id === id);
    return row === undefined || row.deletedAt !== null ? { status: 404 } : { status: 200, body: row };
  }

  if (method === 'GET') {
    return { status: 200, body: stored.filter((entry) => entry.deletedAt === null) };
  }

  if (method === 'DELETE' && id !== null) {
    const row = stored.find((entry) => entry.id === id);
    if (row === undefined || row.deletedAt !== null) {
      return { status: 404 };
    }
    row.deletedAt = new Date().toISOString();
    return { status: 204 };
  }

  return { status: 405 };
}
