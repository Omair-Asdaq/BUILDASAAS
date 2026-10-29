import { valueKey } from '../values.js';
import type { Value } from '../values.js';

/** Keeps the first of every set of rows whose values are all the same (`NULL` the same as `NULL`). */
export function distinctRows<T>(items: readonly T[], valuesOf: (item: T) => readonly Value[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = valuesOf(item).map(valueKey).join('\u0000');
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}
