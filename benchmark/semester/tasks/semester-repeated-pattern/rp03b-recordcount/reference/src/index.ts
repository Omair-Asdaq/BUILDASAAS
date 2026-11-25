/** The corrected implementation. */

const sharedCounts: Record<string, number> = {};

export function recordCount(key: string, counts: Record<string, number> = sharedCounts): Record<string, number> {
  return { ...counts, [key]: (counts[key] ?? 0) + 1 };
}
