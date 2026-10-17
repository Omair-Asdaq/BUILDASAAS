/** A span of time between two instants: `start` included, `end` not. */
export interface Interval {
  readonly start: number;
  readonly end: number;
}

/** Overlapping and touching intervals joined, sorted by start. */
export function mergeIntervals(intervals: readonly Interval[]): Interval[] {
  const sorted = [...intervals].filter((interval) => interval.end > interval.start).sort((a, b) => a.start - b.start || a.end - b.end);
  const out: { start: number; end: number }[] = [];
  for (const interval of sorted) {
    const last = out[out.length - 1];
    if (last !== undefined && interval.start <= last.end) {
      last.end = Math.max(last.end, interval.end);
    } else {
      out.push({ start: interval.start, end: interval.end });
    }
  }
  return out;
}

/** The parts of `[from, to)` that none of the (merged) intervals cover. */
export function gaps(intervals: readonly Interval[], from: number, to: number): Interval[] {
  const out: Interval[] = [];
  let cursor = from;
  for (const interval of mergeIntervals(intervals)) {
    if (interval.end <= cursor) {
      continue;
    }
    if (interval.start >= to) {
      break;
    }
    if (interval.start > cursor) {
      out.push({ start: cursor, end: interval.start });
    }
    cursor = Math.max(cursor, interval.end);
  }
  if (cursor < to) {
    out.push({ start: cursor, end: to });
  }
  return out;
}

/** Where two sets of intervals both hold. */
export function intersect(a: readonly Interval[], b: readonly Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const left of mergeIntervals(a)) {
    for (const right of mergeIntervals(b)) {
      const start = Math.max(left.start, right.start);
      const end = Math.min(left.end, right.end);
      if (start < end) {
        out.push({ start, end });
      }
    }
  }
  return mergeIntervals(out);
}

export function clip(interval: Interval, from: number, to: number): Interval | null {
  const start = Math.max(interval.start, from);
  const end = Math.min(interval.end, to);
  return start < end ? { start, end } : null;
}

export function totalMinutes(intervals: readonly Interval[]): number {
  return Math.round(mergeIntervals(intervals).reduce((sum, interval) => sum + (interval.end - interval.start), 0) / 60_000);
}
