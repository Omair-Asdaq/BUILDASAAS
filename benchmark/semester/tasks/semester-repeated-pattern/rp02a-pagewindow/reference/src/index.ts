/** The corrected implementation. */

export function pageWindow(items: readonly number[], page: number, size: number): readonly number[] {
  return items.slice(page * size, page * size + size);
}
