/** Repeated-pattern pair 9, surface a: deduplication reorders the input. */

export function uniqueIds(ids: readonly string[]): readonly string[] {
  return [...new Set(ids)].sort();
}
