/** Repeated-pattern pair 2, surface a: an inclusive window drops its boundary. */

export function pageWindow(items: readonly number[], page: number, size: number): readonly number[] {
  return items.slice(page * size, page * size + size - 1);
}
