export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

export function paginate<T extends { readonly id: string }>(
  rows: readonly T[],
  options: { readonly limit: number; readonly cursor?: string },
): Page<T> {
  if (!Number.isInteger(options.limit) || options.limit <= 0) {
    throw new RangeError('limit must be a positive integer');
  }

  const sorted = [...rows].sort((left, right) => {
    if (left.id < right.id) {
      return -1;
    }
    if (left.id > right.id) {
      return 1;
    }
    return 0;
  });

  let start = 0;
  if (options.cursor !== undefined) {
    const cursorIndex = sorted.findIndex((row) => row.id === options.cursor);
    if (cursorIndex === -1) {
      throw new Error(`Unknown cursor: ${options.cursor}`);
    }
    start = cursorIndex + 1;
  }

  const items = sorted.slice(start, start + options.limit);
  const nextCursor =
    start + options.limit < sorted.length ? items[items.length - 1].id : null;

  return { items, nextCursor };
}
