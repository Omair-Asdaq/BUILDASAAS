export type Interval = [number, number];

/** Merges overlapping intervals. */
export function mergeIntervals(intervals: readonly (readonly [number, number])[]): Interval[] {
  const result: Interval[] = [];
  for (const interval of intervals) {
    const last = result[result.length - 1];
    if (last !== undefined && interval[0] < last[1]) {
      last[1] = Math.max(last[1], interval[1]);
    } else {
      result.push(interval as Interval);
    }
  }
  return result;
}
