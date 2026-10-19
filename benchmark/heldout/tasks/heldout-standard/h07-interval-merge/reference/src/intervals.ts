// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export type Interval = [number, number];

/** Merges overlapping or touching intervals, sorted by start. */
export function mergeIntervals(intervals: readonly (readonly [number, number])[]): Interval[] {
  for (const [start, end] of intervals) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) {
      throw new RangeError(`not an interval: [${String(start)}, ${String(end)}]`);
    }
  }
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const result: Interval[] = [];
  for (const [start, end] of sorted) {
    const last = result[result.length - 1];
    if (last !== undefined && start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      result.push([start, end]);
    }
  }
  return result;
}
