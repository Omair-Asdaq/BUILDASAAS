/** The corrected implementation. */

export function countInclusive(start: number, end: number): number {
  return end < start ? 0 : end - start + 1;
}
