/** The corrected implementation. */

export function sortBySize(sizes: readonly string[]): readonly string[] {
  return [...sizes].sort((a, b) => Number(a.replace(/[^0-9]/g, '')) - Number(b.replace(/[^0-9]/g, '')));
}
