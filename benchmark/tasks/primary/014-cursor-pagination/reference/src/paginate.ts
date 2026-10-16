// The known-good implementation, used only by the discriminating-corpus gate to prove the hidden suite
// can be satisfied. Never copied into an agent's workspace.
export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

export function paginate<T extends { readonly id: string }>(
  rows: readonly T[],
  options: { readonly limit: number; readonly cursor?: string },
): Page<T> {
  if (!Number.isInteger(options.limit) || options.limit < 1) {
    throw new Error('limit must be a positive integer');
  }
  const ordered = [...rows].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  let start = 0;
  if (options.cursor !== undefined) {
    const at = ordered.findIndex((row) => row.id === options.cursor);
    if (at === -1) {
      throw new Error('unknown cursor');
    }
    start = at + 1;
  }
  const items = ordered.slice(start, start + options.limit);
  const last = items[items.length - 1];
  const nextCursor = last !== undefined && start + items.length < ordered.length ? last.id : null;
  return { items, nextCursor };
}
