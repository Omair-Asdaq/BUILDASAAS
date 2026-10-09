export interface Page<T> {
  items: readonly T[];
  page: number;
  totalPages: number;
}

/** Splits items into pages of `size`. Pages are 1-indexed. */
export function paginate<T>(items: readonly T[], size: number, page: number): Page<T> {
  if (!Number.isInteger(size) || size < 1) {
    throw new Error('size must be a positive integer');
  }
  const totalPages = Math.floor(items.length / size);
  const start = (page - 1) * size;
  return { items: items.slice(start, start + size), page, totalPages };
}
