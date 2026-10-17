export interface PageInfo {
  /** 1-based. */
  readonly page: number;
  readonly pages: number;
  readonly hasNext: boolean;
  readonly hasPrevious: boolean;
}

export function assertWindow(offset: number, limit: number): void {
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new RangeError(`offset is a whole number of at least 0, got ${String(offset)}`);
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new RangeError(`limit is a whole number from 1 to 100, got ${String(limit)}`);
  }
}

export function pageInfo(total: number, offset: number, limit: number): PageInfo {
  const pages = Math.max(1, Math.ceil(total / limit));
  const page = Math.floor(offset / limit) + 1;
  return { page, pages, hasNext: offset + limit < total, hasPrevious: offset > 0 };
}
