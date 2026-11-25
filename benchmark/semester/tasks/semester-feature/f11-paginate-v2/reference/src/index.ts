/** The corrected implementation. */

export function paginateV2(items: readonly unknown[], page: number, size: number): readonly unknown[] {
  const start = Math.max(0, page) * Math.max(1, size);
  return items.slice(start, start + Math.max(1, size));
}
