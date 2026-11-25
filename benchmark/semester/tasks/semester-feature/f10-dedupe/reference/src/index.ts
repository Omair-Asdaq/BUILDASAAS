/** The corrected implementation. */

export function dedupe(items: readonly string[]): readonly string[] {
  return [...new Set(items)];
}
