# mergeIntervals

`snapshot/` has `src/intervals.ts` with `mergeIntervals(intervals: readonly (readonly [number, number])[])`,
used to merge booked time ranges, and a suite (`npm test`) that passes. Callers found that it only works on input
sorted by start, that `[1, 3]` and `[3, 5]` stay apart, and that the caller's own intervals change after a call.

What must hold after your change:

1. Every interval is `[start, end]` with finite numbers and `start <= end`. Any other interval throws a
   `RangeError`, before anything is merged.
2. The result is sorted by start, and intervals that overlap or touch (the next start is at most the current
   end) are merged into one, from the smallest start to the largest end among them.
3. The input array and its intervals are never modified; every interval in the result is a new array.

The existing suite keeps passing.
