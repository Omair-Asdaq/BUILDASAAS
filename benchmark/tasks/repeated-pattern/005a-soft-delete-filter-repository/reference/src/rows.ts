// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export interface Row {
  id: string;
  value: string;
  deletedAt: string | null;
}

export const rows: Row[] = [
  { id: 'a', value: 'live', deletedAt: null },
  { id: 'b', value: 'gone', deletedAt: '2026-01-01T00:00:00.000Z' },
];

export function getById(id: string): Row | null {
  return rows.find((row) => row.id === id && row.deletedAt === null) ?? null;
}

export function list(): Row[] {
  return rows.filter((row) => row.deletedAt === null);
}
