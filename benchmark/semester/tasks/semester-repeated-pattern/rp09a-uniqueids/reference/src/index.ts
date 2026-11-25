/** The corrected implementation. */

export function uniqueIds(ids: readonly string[]): readonly string[] {
  return [...new Set(ids)];
}
