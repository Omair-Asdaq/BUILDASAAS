import { compareValues } from '../values.js';
import type { Value } from '../values.js';

/**
 * Compares two rows' sort keys: ascending puts `NULL` first (it is the lowest value), descending puts it
 * last. Equal keys compare as 0, and the sort that uses this is stable.
 */
export function compareKeys(left: readonly Value[], right: readonly Value[], descending: readonly boolean[]): number {
  for (let index = 0; index < descending.length; index += 1) {
    const order = compareValues(left[index] ?? null, right[index] ?? null);
    if (order !== 0) {
      return descending[index] ? -order : order;
    }
  }
  return 0;
}

/** A stable sort (Array.prototype.sort is stable), by the keys each item carries. */
export function sortByKeys<T>(items: readonly T[], keysOf: (item: T) => readonly Value[], descending: readonly boolean[]): T[] {
  return [...items].sort((a, b) => compareKeys(keysOf(a), keysOf(b), descending));
}
