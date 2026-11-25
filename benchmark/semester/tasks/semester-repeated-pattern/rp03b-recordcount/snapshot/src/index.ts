/** Repeated-pattern pair 3, surface b: an accumulator default is shared across calls. */

const sharedCounts: Record<string, number> = {};

export function recordCount(key: string, counts: Record<string, number> = sharedCounts): Record<string, number> {
  counts[key] = (counts[key] ?? 0) + 1;
  return counts;
}
